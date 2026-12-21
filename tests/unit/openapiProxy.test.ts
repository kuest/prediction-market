import { afterEach, describe, expect, it, mock } from 'bun:test'

import { PLAYGROUND_REQUEST_HEADER, preparePlaygroundRequest } from '@/lib/openapi-playground-request'

import { hoisted, stubGlobal, unstubAllGlobals } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  fetch: mock(),
}))

void mock.module('@/lib/openapi-servers', () => ({
  OPENAPI_SERVER_URLS: {
    dataApi: 'https://data-api.kuest.com',
    gamma: 'https://gamma-api.kuest.com',
  },
}))

void mock.module('@/lib/site-url', () => ({
  default: mock(() => 'https://prediction.example'),
}))

const { GET, POST } = await import('@/lib/openapi-proxy')

describe('openapi proxy', () => {
  it('forwards a playground POST as a Gamma GET with the configured creator', async () => {
    const previousSiteUrl = process.env.SITE_URL
    process.env.SITE_URL = 'https://prediction.example'
    mocks.fetch.mockResolvedValueOnce(Response.json([{ id: 'market' }]))
    stubGlobal('fetch', mocks.fetch)

    try {
      const target = 'https://gamma-api.kuest.com/markets?limit=20&offset=0&ascending=false&creator=other.example'
      const proxyUrl = new URL('https://prediction.example/docs/api/proxy')
      proxyUrl.searchParams.set('url', target)
      proxyUrl.searchParams.set('method', 'GET')
      const response = await POST(new Request(proxyUrl, preparePlaygroundRequest({ method: 'POST' })))

      const [upstreamUrl, options] = mocks.fetch.mock.calls[0] as [string, RequestInit]
      const parsedUrl = new URL(upstreamUrl)
      expect(options.method).toBe('GET')
      expect(options.body).toBeUndefined()
      expect(new Headers(options.headers).has(PLAYGROUND_REQUEST_HEADER)).toBe(false)
      expect(parsedUrl.searchParams.get('limit')).toBe('20')
      expect(parsedUrl.searchParams.get('offset')).toBe('0')
      expect(parsedUrl.searchParams.get('ascending')).toBe('false')
      expect(parsedUrl.searchParams.get('creator')).toBe('prediction.example')
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual([{ id: 'market' }])
    } finally {
      if (previousSiteUrl === undefined) {
        delete process.env.SITE_URL
      } else {
        process.env.SITE_URL = previousSiteUrl
      }
    }
  })

  it('rejects unsupported playground methods', async () => {
    stubGlobal('fetch', mocks.fetch)
    const response = await POST(
      new Request('https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com&method=CONNECT', {
        ...preparePlaygroundRequest({ method: 'POST' }),
      }),
    )

    expect(response.status).toBe(400)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('forwards the body for a playground POST request', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ ok: true }))
    stubGlobal('fetch', mocks.fetch)
    const response = await POST(
      new Request('https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com&method=POST', {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLAYGROUND_REQUEST_HEADER]: '1' },
        body: '{"value":1}',
      }),
    )

    const options = mocks.fetch.mock.calls[0]?.[1] as RequestInit
    expect(options.method).toBe('POST')
    expect(new TextDecoder().decode(options.body as ArrayBuffer)).toBe('{"value":1}')
    expect(response.status).toBe(200)
  })

  it.each(['PUT', 'PATCH', 'DELETE'])('rejects a cross-site form POST overriding the method to %s', async (method) => {
    stubGlobal('fetch', mocks.fetch)
    const response = await POST(
      new Request(`https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com&method=${method}`, {
        method: 'POST',
        headers: { origin: 'https://attacker.example', 'content-type': 'application/x-www-form-urlencoded' },
        body: 'value=1',
      }),
    )

    expect(response.status).toBe(403)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each(['PUT', 'PATCH', 'DELETE'])('forwards a playground %s request with its body', async (method) => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ ok: true }))
    stubGlobal('fetch', mocks.fetch)
    const response = await POST(
      new Request(`https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com&method=${method}`, {
        ...preparePlaygroundRequest({ method: 'POST', headers: { 'content-type': 'application/json' } }),
        body: '{"value":1}',
      }),
    )

    const options = mocks.fetch.mock.calls[0]?.[1] as RequestInit
    expect(options.method).toBe(method)
    expect(new TextDecoder().decode(options.body as ArrayBuffer)).toBe('{"value":1}')
    expect(response.status).toBe(200)
  })

  afterEach(() => {
    unstubAllGlobals()
    mocks.fetch.mockReset()
  })

  it('does not forward app cookies to upstream docs APIs', async () => {
    mocks.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'access-control-allow-origin': '*',
          'content-type': 'application/json',
          'set-cookie': 'upstream=session',
        },
      }),
    )
    stubGlobal('fetch', mocks.fetch)

    const response = await GET(
      new Request('https://prediction.example/docs/api/proxy?url=https%3A%2F%2Fdata-api.kuest.com%2Fv1%2Fevents', {
        method: 'GET',
        headers: {
          authorization: 'Bearer docs-token',
          cookie: 'better-auth.session_token=secret; l2-auth-context=secret',
          cookie2: 'legacy=secret',
        },
      }),
    )

    expect(mocks.fetch).toHaveBeenCalledTimes(1)

    const fetchInit = mocks.fetch.mock.calls[0]?.[1] as RequestInit
    const upstreamHeaders = new Headers(fetchInit.headers)

    expect(upstreamHeaders.get('cookie')).toBeNull()
    expect(upstreamHeaders.get('cookie2')).toBeNull()
    expect(upstreamHeaders.get('authorization')).toBe('Bearer docs-token')
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('content-type')).toBe('application/json')
  })

  it.each([301, 302, 303, 307, 308])('rejects a %i redirect without forwarding the destination', async (status) => {
    mocks.fetch.mockResolvedValueOnce(Response.redirect('https://other.test/', status))
    stubGlobal('fetch', mocks.fetch)

    const response = await GET(new Request('https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com'))

    expect(mocks.fetch.mock.calls[0]?.[1].redirect).toBe('manual')
    expect(response.status).toBe(502)
    expect(response.headers.get('location')).toBeNull()
  })

  it('preserves a 304 response without adding a body or a content type', async () => {
    mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: '"v1"' } }))
    stubGlobal('fetch', mocks.fetch)

    const response = await GET(new Request('https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com'))

    expect(response.status).toBe(304)
    expect(response.body).toBeNull()
    expect(response.headers.get('etag')).toBe('"v1"')
    expect(response.headers.get('content-type')).toBeNull()
  })

  it('keeps structured API errors as JSON', async () => {
    const problem = { title: 'Invalid request' }
    mocks.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify(problem), {
        status: 400,
        headers: { 'content-type': 'application/problem+json; charset=utf-8' },
      }),
    )
    stubGlobal('fetch', mocks.fetch)

    const response = await GET(new Request('https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com'))

    expect(response.status).toBe(400)
    expect(response.headers.get('content-type')).toBe('application/json')
    await expect(response.json()).resolves.toEqual(problem)
  })

  it.each(['text/html', 'image/svg+xml'])('serves %s as inert text', async (type) => {
    mocks.fetch.mockResolvedValueOnce(new Response('example', { headers: { 'content-type': type } }))
    stubGlobal('fetch', mocks.fetch)

    const response = await GET(new Request('https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com'))

    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toContain('sandbox')
    expect(await response.text()).toBe('example')
  })
})
