import { afterEach, beforeEach, describe, expect, it, jest, mock } from 'bun:test'
import * as actualNextCache from 'next/cache'

import { SUPPORTED_LOCALES } from '@/i18n/locales'
import { buildSportsSlugResolver } from '@/lib/sports-slug-mapping'

import { hoisted, stubEnv, unstubAllEnvs, useFakeTimers, useRealTimers } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  cacheTag: mock(),
  getPages: mock(),
  select: mock(),
}))

void mock.module('next/cache', () => ({
  ...actualNextCache,
  cacheTag: (...args: any[]) => mocks.cacheTag(...args),
  unstable_cache: (callback: (...args: any[]) => unknown) => callback,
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
  loadEnabledLocales: async () => [...SUPPORTED_LOCALES],
}))

const { GET: getSitemapIndex } = await import('@/app/sitemap.xml/route')
const { default: getSitemap, generateSitemaps } = await import('@/app/sitemaps/sitemap')
const { DOCS_SITEMAP_ID, buildDocsSitemapEntries, getDynamicSitemapEntriesById } = await import('@/lib/sitemap')

describe('sitemap docs entries', () => {
  beforeEach(() => {
    mocks.cacheTag.mockReset()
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

    await expect(getDynamicSitemapEntriesById(DOCS_SITEMAP_ID)).resolves.toEqual([
      { path: '/docs', lastModified: '2026-04-27' },
      { path: '/docs/api-reference/rate-limits', lastModified: '2026-04-27' },
    ])
  })
})

describe('generated sitemap index', () => {
  afterEach(() => {
    unstubAllEnvs()
  })

  it('links to every generated chunk and preserves the first historical URL', async () => {
    stubEnv('POSTGRES_URL', 'postgres://example.invalid/metadata')
    stubEnv('SITE_URL', 'https://markets.example')
    mocks.getPages.mockReturnValue([{ url: '/docs' }])
    const now = new Date('2026-12-02T00:00:00.000Z')
    const predictionRows = Array.from({ length: 501 }, (_, index) => ({
      event_slug: `market-${index.toString().padStart(3, '0')}`,
      market_slug: 'will-it-happen',
      updated_at: now,
    }))
    const eventRows = [
      ...Array.from({ length: 501 }, (_, index) => ({
        slug: `open-${index.toString().padStart(3, '0')}`,
        status: 'active',
        updated_at: now,
        has_unresolved_markets: true,
      })),
      ...Array.from({ length: 501 }, (_, index) => ({
        slug: `closed-${index.toString().padStart(3, '0')}`,
        status: 'resolved',
        updated_at: now,
      })),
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
    expect([...(await response.text()).matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1])).toEqual(
      expectedIds.map((id) => `https://markets.example/sitemaps/${id}.xml`),
    )
    expect(await generateSitemaps()).toEqual(expectedIds.map((id) => ({ id })))

    const children = await Promise.all(expectedIds.slice(3).map((id) => getSitemap({ id: Promise.resolve(id) })))
    expect(children.map((entries) => entries.length)).toEqual([6000, 12, 6000, 12, 6000, 12])
    for (const offset of [0, 2, 4]) {
      const urls = children.slice(offset, offset + 2).flatMap((rows) => rows.map(({ url }) => url))
      expect(new Set(urls).size).toBe(6012)
    }

    expect(await getSitemap({ id: Promise.resolve('predictions-003') })).toEqual([])
  })
})
