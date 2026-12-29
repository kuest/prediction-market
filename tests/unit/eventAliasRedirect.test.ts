import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { NextRequest } from 'next/server'

import { hoisted, stubGlobal, unstubAllGlobals } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  route: mock(),
  session: mock(),
  fetch: mock(),
}))

void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: { getEventRouteBySlug: (...args: unknown[]) => mocks.route(...args) },
}))
void mock.module('@/lib/auth', () => ({
  auth: { api: { getSession: (...args: unknown[]) => mocks.session(...args) } },
}))
void mock.module('@/lib/admin', () => ({ isAdminWallet: () => false }))

const { GET } = await import('@/app/api/event-alias/[slug]/route')
const { default: proxy } = await import('@/proxy')
const { resolveSettledEventAlias } = await import('@/lib/event-alias-redirect')

const slug = 'btc-updown-15m-1793623500'
const settled = {
  slug,
  status: 'resolved',
  series_slug: 'btc-up-or-down-15m',
  total_markets_count: 1,
}
const alias = `/event/${slug}/${slug}`
const canonical = `/event/${slug}`
const env = {
  SITE_URL: process.env.SITE_URL,
  VERCEL_ENV: process.env.VERCEL_ENV,
  VERCEL_DEPLOYMENT_ID: process.env.VERCEL_DEPLOYMENT_ID,
}
const deploymentId = 'dpl_fixture'

function positiveResponse(id = deploymentId) {
  return new Response('1', { headers: { 'X-Event-Alias-Deployment': id } })
}

async function lookup(value = slug, search = '') {
  return GET(new Request(`https://kuest.test/api/event-alias/${value}${search}`), {
    params: Promise.resolve({ slug: value }),
  })
}

describe('settled event alias redirect', () => {
  beforeEach(() => {
    process.env.SITE_URL = 'https://kuest.test'
    process.env.VERCEL_ENV = 'production'
    process.env.VERCEL_DEPLOYMENT_ID = deploymentId
    mocks.route.mockReset().mockResolvedValue({ data: settled, error: null })
    mocks.fetch.mockReset().mockImplementation(() => Promise.resolve(positiveResponse()))
    mocks.session.mockReset().mockResolvedValue(null)
    stubGlobal('fetch', mocks.fetch)
  })

  afterEach(() => {
    unstubAllGlobals()
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  it('returns a real empty 308 from proxy before rendering and preserves locale and query', async () => {
    const search = '?outcomeIndex=1&conditionId=0x123&next=https%3A%2F%2Fevil.test'
    const response = await proxy(new NextRequest(`https://other-domain.test/pt${alias}${search}`))
    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe(`https://other-domain.test/pt${canonical}${search}`)
    expect(await response.text()).toBe('')
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    const [url, options] = mocks.fetch.mock.calls[0]!
    expect(url.toString()).toBe(`https://kuest.test/api/event-alias/${slug}`)
    expect(options.redirect).toBe('error')
    expect(options.headers).toEqual({ 'x-deployment-id': deploymentId })
    expect(mocks.session).not.toHaveBeenCalled()
    expect(mocks.route).not.toHaveBeenCalled()
  })

  it('strips the default locale without losing the query', async () => {
    const response = await proxy(new NextRequest(`https://kuest.test/en${alias}?outcomeIndex=0`))
    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe(`https://kuest.test${canonical}?outcomeIndex=0`)
  })

  it.each([
    canonical,
    `/event/${slug}/different-market`,
    '/event/ordinary-event/ordinary-event',
    '/sports/soccer/example/example',
    '/docs',
    '/api/event-alias/anything',
  ])('avoids lookup on %s', async (pathname) => {
    await proxy(new NextRequest(`https://kuest.test${pathname}`))
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('avoids lookup on POST', async () => {
    await proxy(new NextRequest(`https://kuest.test${alias}`, { method: 'POST' }))
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('falls back to normal routing for negative, unexpected or failed lookup', async () => {
    mocks.fetch
      .mockResolvedValueOnce(new Response('0'))
      .mockResolvedValueOnce(new Response('1', { status: 503 }))
      .mockResolvedValueOnce(positiveResponse('different-deployment'))
      .mockRejectedValueOnce(new Error('network'))
    for (let index = 0; index < 4; index++) {
      const response = await proxy(new NextRequest(`https://kuest.test${alias}`))
      expect(response.status).not.toBe(308)
    }
  })

  it('configures a tiny positive CDN response shared across locales', async () => {
    const response = await lookup()
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('1')
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('public, max-age=86400')
    expect(response.headers.get('Vercel-Cache-Tag')).toBe(`event:${slug}`)
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect(response.headers.get('X-Event-Alias-Deployment')).toBe(deploymentId)
    expect(mocks.route).toHaveBeenCalledTimes(1)
    expect(mocks.route).toHaveBeenCalledWith(slug, 'alias')
  })

  it.each([
    { status: 'active' },
    { status: 'archived' },
    { total_markets_count: 2 },
    { series_slug: 'ordinary-series' },
    { sports_sport_slug: 'soccer', sports_event_slug: 'match', sports_section: 'games' },
    { slug: 'different-slug' },
  ])('returns a short-lived negative result for %j', async (event) => {
    mocks.route.mockResolvedValue({ data: { ...settled, ...event }, error: null })
    const response = await lookup()
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('0')
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('public, max-age=30')
  })

  it('does not cache transient lookup errors as negative results', async () => {
    mocks.route.mockResolvedValue({ data: null, error: 'Database unavailable' })
    const response = await lookup()
    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBeNull()
  })

  it('caches confirmed absent aliases briefly', async () => {
    mocks.route.mockResolvedValue({ data: null, error: 'Event not found' })
    const response = await lookup()
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('0')
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('public, max-age=30')
  })

  it('uses the preview deployment URL rather than the production site', async () => {
    expect(
      await resolveSettledEventAlias(alias, {
        VERCEL_ENV: 'preview',
        VERCEL_DEPLOYMENT_ID: deploymentId,
        VERCEL_URL: 'preview-kuest.vercel.app',
        SITE_URL: 'https://production.test',
      }),
    ).toBe(canonical)
    expect(mocks.fetch.mock.calls[0]![0].toString()).toBe(`https://preview-kuest.vercel.app/api/event-alias/${slug}`)
  })

  it('keeps self-hosted lookups on loopback even when SITE_URL is external', async () => {
    expect(
      await resolveSettledEventAlias(alias, {
        PORT: '3210',
        SITE_URL: 'https://production.test',
      }),
    ).toBe(canonical)
    expect(mocks.fetch.mock.calls[0]![0].toString()).toBe(`http://127.0.0.1:3210/api/event-alias/${slug}`)
    expect(mocks.fetch.mock.calls[0]![1].headers).toBeUndefined()
  })

  it('does not look up production from a preview without its own URL', async () => {
    expect(
      await resolveSettledEventAlias(alias, {
        VERCEL_ENV: 'preview',
        SITE_URL: 'https://production.test',
      }),
    ).toBeNull()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('rejects malformed or query-bearing direct lookup requests without touching the database', async () => {
    for (const response of [await lookup('other-event'), await lookup(slug, '?anything=1')]) {
      expect(response.status).toBe(400)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
    expect(mocks.route).not.toHaveBeenCalled()
  })
})
