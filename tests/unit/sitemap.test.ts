import { afterEach, beforeEach, describe, expect, it, jest, mock } from 'bun:test'
import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import * as actualNextCache from 'next/cache'
import * as actualNextServer from 'next/server'

import { SUPPORTED_LOCALES } from '@/i18n/locales'
import { buildSportsSlugResolver } from '@/lib/sports-slug-mapping'

import { hoisted, stubEnv, unstubAllEnvs, useFakeTimers, useRealTimers } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  cacheTag: mock(),
  cacheLife: mock(),
  getPages: mock(),
  select: mock(),
}))

void mock.module('next/cache', () => ({
  ...actualNextCache,
  cacheTag: (...args: any[]) => mocks.cacheTag(...args),
  cacheLife: (...args: any[]) => mocks.cacheLife(...args),
  unstable_cache: (callback: (...args: any[]) => unknown) => callback,
}))

void mock.module('next/server', () => ({
  ...actualNextServer,
  connection: async () => {},
}))

void mock.module('@/lib/source', () => ({
  source: {
    getPages: (...args: any[]) => mocks.getPages(...args),
  },
}))

void mock.module('@/lib/drizzle', () => ({ db: { select: mocks.select } }))
void mock.module('@/lib/db/queries/sports-menu', () => ({
  getSportsSlugResolverFromDb: async () => buildSportsSlugResolver([]),
}))
void mock.module('@/lib/db/queries/tag', () => ({
  TagRepository: { getMainTags: async () => ({ data: [] }) },
}))
void mock.module('@/i18n/locale-settings', () => ({
  loadEnabledLocales: async () => SUPPORTED_LOCALES.slice(0, 6),
}))

const { GET: getSitemapIndex } = await import('@/app/sitemap.xml/route')
const { GET: getSitemapFile } = await import('@/app/sitemaps/[file]/route')
const { buildDocsSitemapEntries } = await import('@/lib/sitemap')

function getSitemapFileById(id: string) {
  const file = `${id}.xml`
  return getSitemapFile(new Request(`https://markets.example/sitemaps/${file}`), {
    params: Promise.resolve({ file }),
  })
}

function extractSitemapUrls(xml: string) {
  return [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1])
}

describe('sitemap docs entries', () => {
  beforeEach(() => {
    mocks.cacheTag.mockReset()
    mocks.cacheLife.mockReset()
    mocks.getPages.mockReset()
    mocks.select.mockReset()
  })

  afterEach(() => {
    useRealTimers()
    unstubAllEnvs()
  })

  it('keeps only canonical docs paths sorted and deduped', () => {
    const entries = buildDocsSitemapEntries(
      [
        { url: '/docs/users/getting-started/' },
        { url: '/activity' },
        { url: ' /docs ' },
        { url: '/docs/users/getting-started' },
        { url: '/docs/api-reference' },
      ],
      '2026-04-27',
    )

    expect(entries).toEqual([
      { path: '/docs', lastModified: '2026-04-27' },
      { path: '/docs/api-reference', lastModified: '2026-04-27' },
      { path: '/docs/users/getting-started', lastModified: '2026-04-27' },
    ])
  })

  it('serves the docs sitemap from the docs source', async () => {
    useFakeTimers()
    jest.setSystemTime(new Date('2026-04-27T12:00:00.000Z'))
    mocks.getPages.mockReturnValue([{ url: '/docs' }, { url: '/docs/api-reference/rate-limits' }])

    stubEnv('SITE_URL', 'https://markets.example')
    const xml = await (await getSitemapFileById('docs')).text()
    expect(extractSitemapUrls(xml)).toEqual([
      'https://markets.example/docs',
      'https://markets.example/docs/api-reference/rate-limits',
    ])
    expect(xml).toContain('<lastmod>2026-04-27</lastmod>')
  })
})

describe('generated sitemap index', () => {
  it('redirects the old closed-month first chunk URL without loading sitemap data', async () => {
    const databaseCalls = mocks.select.mock.calls.length
    const response = await getSitemapFileById('events-closed-2026-12-001')

    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe('/sitemaps/events-closed-2026-12.xml')
    expect(mocks.select).toHaveBeenCalledTimes(databaseCalls)
  })

  afterEach(() => {
    useRealTimers()
    unstubAllEnvs()
  })

  it('keeps settled Up/Down history without redundant aliases or unreliable lastmod dates', async () => {
    stubEnv('POSTGRES_URL', 'postgres://example.invalid/metadata')
    stubEnv('SITE_URL', 'https://markets.example')
    mocks.getPages.mockReturnValue([])
    const updatedAt = new Date('2026-12-25T12:00:00Z')
    const resolvedAt = new Date('2026-11-30T23:00:00Z')
    const series = 'btc-up-or-down-15m'
    const resolvedSlug = 'btc-updown-15m-1764540000'
    const activeSlug = 'btc-updown-15m-1766700000'
    const eventRows = [
      { slug: resolvedSlug, status: 'resolved', series_slug: series, updated_at: updatedAt, resolved_at: resolvedAt },
      { slug: activeSlug, status: 'active', series_slug: series, updated_at: updatedAt, has_unresolved_markets: true },
      { slug: 'other', status: 'resolved', updated_at: resolvedAt, resolved_at: resolvedAt },
    ]
    const predictionRows = [
      {
        event_slug: resolvedSlug,
        market_slug: resolvedSlug,
        status: 'resolved',
        series_slug: series,
        total_markets_count: 1,
        updated_at: updatedAt,
      },
      {
        event_slug: activeSlug,
        market_slug: activeSlug,
        status: 'active',
        series_slug: series,
        total_markets_count: 1,
        updated_at: updatedAt,
      },
      {
        event_slug: 'multi',
        market_slug: 'multi',
        status: 'resolved',
        series_slug: series,
        total_markets_count: 2,
        updated_at: updatedAt,
      },
      { event_slug: 'other', market_slug: 'outcome', status: 'resolved', updated_at: updatedAt },
      { event_slug: 'other', market_slug: 'outcome', status: 'resolved', updated_at: resolvedAt },
    ]
    mocks.select.mockImplementation((columns?: Record<string, unknown>) => {
      const query = {
        from: () => query,
        leftJoin: () => query,
        innerJoin: () => query,
        where: () => query,
        orderBy: async () => (columns?.event_slug ? predictionRows : eventRows),
      }
      return query
    })

    const predictions = await (await getSitemapFileById('predictions-001')).text()
    expect(extractSitemapUrls(predictions)).not.toContain(
      `https://markets.example/event/${resolvedSlug}/${resolvedSlug}`,
    )
    expect(predictions).not.toContain(`/pt/event/${resolvedSlug}/${resolvedSlug}`)
    expect(extractSitemapUrls(predictions)).toContain(`https://markets.example/event/${activeSlug}/${activeSlug}`)
    expect(extractSitemapUrls(predictions)).toContain('https://markets.example/event/multi/multi')
    const otherMarket = predictions
      .split('<url>')
      .find((node) => node.startsWith('\n<loc>https://markets.example/event/other/outcome</loc>'))
    expect(otherMarket).toContain('<lastmod>2026-12-25</lastmod>')

    const closed = await (await getSitemapFileById('events-closed-2026-11')).text()
    expect(extractSitemapUrls(closed)).toContain(`https://markets.example/event/${resolvedSlug}`)
    const closedEvent = closed
      .split('<url>')
      .find((node) => node.startsWith(`\n<loc>https://markets.example/event/${resolvedSlug}</loc>`))
    expect(closedEvent).toBeDefined()
    expect(closedEvent).not.toContain('<lastmod>')
    expect(closedEvent).toContain(`hreflang="pt" href="https://markets.example/pt/event/${resolvedSlug}"`)
    expect(closedEvent).toContain(`hreflang="x-default" href="https://markets.example/event/${resolvedSlug}"`)
    expect(extractSitemapUrls(closed)).toContain(`https://markets.example/pt/event/${resolvedSlug}`)
    const otherEvent = closed
      .split('<url>')
      .find((node) => node.startsWith('\n<loc>https://markets.example/event/other</loc>'))
    expect(otherEvent).toContain('<lastmod>2026-11-30</lastmod>')

    const active = await (await getSitemapFileById('events-active-001')).text()
    expect(extractSitemapUrls(active)).toContain(`https://markets.example/event/${activeSlug}`)
    expect(active).toContain('<lastmod>2026-12-25</lastmod>')

    const index = await (await getSitemapIndex()).text()
    const closedIndex = index
      .split('<sitemap>')
      .find((node) => node.includes('<loc>https://markets.example/sitemaps/events-closed-2026-11.xml</loc>'))
    expect(closedIndex).toBeDefined()
    expect(closedIndex).not.toContain('<lastmod>')
  })

  it('does not load prediction or event history for base and docs sitemaps', async () => {
    stubEnv('POSTGRES_URL', 'postgres://example.invalid/metadata')
    stubEnv('SITE_URL', 'https://markets.example')
    mocks.getPages.mockReturnValue([{ url: '/docs' }])
    const before = mocks.select.mock.calls.length
    expect((await getSitemapFileById('base')).status).toBe(200)
    expect((await getSitemapFileById('docs')).status).toBe(200)
    expect(mocks.select.mock.calls.length).toBe(before)
  })

  it('links to every generated chunk and preserves the first historical URL', async () => {
    useFakeTimers()
    jest.setSystemTime(new Date('2026-12-02T12:15:00.000Z'))
    mocks.cacheLife.mockClear()
    mocks.cacheTag.mockClear()
    stubEnv('POSTGRES_URL', 'postgres://example.invalid/metadata')
    stubEnv('SITE_URL', 'https://markets.example')
    mocks.getPages.mockReturnValue([{ url: '/docs' }])
    const now = new Date('2026-12-02T00:00:00.000Z')
    const predictionRows = Array.from({ length: 1001 }, (_, index) => ({
      event_slug: `market-${index.toString().padStart(3, '0')}`,
      market_slug: 'will-it-happen',
      updated_at: now,
    }))
    const eventRows = [
      ...Array.from({ length: 1001 }, (_, index) => ({
        slug: `open-${index.toString().padStart(3, '0')}`,
        status: 'active',
        updated_at: now,
        has_unresolved_markets: true,
      })),
      ...Array.from({ length: 1001 }, (_, index) => ({
        slug: `closed-${index.toString().padStart(3, '0')}`,
        status: 'resolved',
        updated_at: now,
      })),
    ]
    const eventPredicates: string[] = []
    const dialect = new PgDialect()
    mocks.select.mockImplementation((columns?: Record<string, unknown>) => {
      const query = {
        from: () => query,
        leftJoin: () => query,
        innerJoin: () => query,
        where: (predicate: Parameters<PgDialect['sqlToQuery']>[0]) => {
          if (columns?.slug) {
            const built = dialect.sqlToQuery(predicate)
            eventPredicates.push(JSON.stringify(built))
          }
          return query
        },
        getSQL: () => sql`SELECT 1`,
        orderBy: async () => (columns?.event_slug ? predictionRows : eventRows),
      }
      return query
    })

    const expectedIds = [
      'base',
      'docs',
      'categories',
      'predictions-001',
      'predictions-002',
      'events-active-001',
      'events-active-002',
      'events-closed-2026-12',
      'events-closed-2026-12-002',
    ]
    const response = await getSitemapIndex()
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=960, must-revalidate')
    expect(response.headers.get('vercel-cdn-cache-control')).toBe('public, max-age=960')
    expect(response.headers.get('vercel-cache-tag')).toBe('sitemap')
    expect(extractSitemapUrls(await response.text())).toEqual(
      expectedIds.map((id) => `https://markets.example/sitemaps/${id}.xml`),
    )

    expect(eventPredicates).toHaveLength(2)
    const indexPredicates = [...eventPredicates]
    expect(indexPredicates[0]).not.toBe(indexPredicates[1])
    eventPredicates.length = 0
    expect(mocks.cacheTag.mock.calls.filter(([tag]) => tag === 'sitemap')).toHaveLength(5)

    const children = await Promise.all(
      expectedIds.slice(3).map(async (id) => {
        const child = await getSitemapFileById(id)
        expect(child.status).toBe(200)
        expect(child.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=960, must-revalidate')
        expect(child.headers.get('vercel-cdn-cache-control')).toBe('public, max-age=960')
        expect(child.headers.get('vercel-cache-tag')).toBe('sitemap')
        const xml = await child.text()
        expect(Buffer.byteLength(xml, 'utf8')).toBeLessThan(4 * 1024 * 1024)
        return extractSitemapUrls(xml)
      }),
    )
    expect(children.every((entries) => entries.length > 0 && entries.length <= 6000)).toBe(true)
    // Child routes use exactly the two index query scopes, not a third full-history snapshot.
    expect(new Set(eventPredicates)).toEqual(new Set(indexPredicates))
    expect(mocks.cacheLife).toHaveBeenCalledWith({ stale: 0, revalidate: 960, expire: 1020 })
    expect(mocks.cacheTag).toHaveBeenCalledWith('sitemap')
    for (const offset of [0, 2, 4]) {
      expect(new Set(children.slice(offset, offset + 2).flat()).size).toBe(6006)
    }

    const missing = await getSitemapFileById('predictions-003')
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).toBe('no-store')
  })
})
