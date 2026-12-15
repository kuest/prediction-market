import { afterEach, describe, expect, it, mock } from 'bun:test'

import { hoisted, stubGlobal, unstubAllGlobals } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  fetch: mock(),
}))

void mock.module('@/lib/openapi-servers', () => ({
  OPENAPI_SERVER_URLS: {
    dataApi: 'https://data-api.kuest.com',
  },
}))

void mock.module('@/lib/site-url', () => ({
  default: mock(() => 'https://prediction.example'),
}))

const { GET } = await import('@/lib/openapi-proxy')

describe('openapi proxy', () => {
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

  it('rejects upstream redirects without forwarding the destination', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.redirect('https://other.test/', 307))
    stubGlobal('fetch', mocks.fetch)

    const response = await GET(new Request('https://prediction.example/docs/api/proxy?url=https://data-api.kuest.com'))

    expect(mocks.fetch.mock.calls[0]?.[1].redirect).toBe('manual')
    expect(response.status).toBe(502)
    expect(response.headers.get('location')).toBeNull()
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
