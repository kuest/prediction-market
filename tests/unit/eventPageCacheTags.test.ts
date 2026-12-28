import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  getEventPageCacheLife,
  PUBLIC_EVENT_PAGE_CACHE_LIFE,
  RESOLVED_EVENT_PAGE_CACHE_LIFE,
} from '@/lib/event-page-cache'

const cachedEventPages = [
  {
    functionName: 'CachedEventPageContent',
    path: 'src/app/[locale]/(platform)/event/[slug]/page.tsx',
  },
  {
    functionName: 'CachedEventMarketPageContent',
    path: 'src/app/[locale]/(platform)/event/[slug]/[market]/page.tsx',
  },
] as const

describe('event page cache tags', () => {
  it('uses a one-minute shared cache with one hour of stale revalidation', () => {
    expect(PUBLIC_EVENT_PAGE_CACHE_LIFE).toEqual({ stale: 60, revalidate: 60, expire: 3_660 })
  })

  it.each(['active', 'resolved', 'archived'] as const)('revalidates successful %s pages on demand only', (status) => {
    const event = { status, tags: [] }
    expect(getEventPageCacheLife(event)).toEqual({
      stale: status === 'active' ? 60 : 300,
      revalidate: Infinity,
      expire: Infinity,
    })
    expect(getEventPageCacheLife(event, true)).toEqual(
      status === 'active' ? PUBLIC_EVENT_PAGE_CACHE_LIFE : { stale: 60, revalidate: 900, expire: 3_660 },
    )
  })

  it.each([
    { sports_sport_slug: 'soccer', tags: [] },
    { sports_teams: [{ name: 'A' }], tags: [] },
    { tags: [{ id: 1, slug: 'sports', name: 'Esportes', isMainCategory: true }] },
  ])('preserves score freshness for sports identified by %j', (details) => {
    expect(getEventPageCacheLife({ status: 'active', ...details })).toBe(PUBLIC_EVENT_PAGE_CACHE_LIFE)
    expect(getEventPageCacheLife({ status: 'resolved', ...details })).toBe(RESOLVED_EVENT_PAGE_CACHE_LIFE)
    expect(getEventPageCacheLife({ status: 'resolved', ...details }, true)).toBe(PUBLIC_EVENT_PAGE_CACHE_LIFE)
  })

  it.each(cachedEventPages)('tags $functionName with its event slug', ({ functionName, path }) => {
    const source = readFileSync(resolve(process.cwd(), path), 'utf8')
    const functionStart = source.indexOf(`async function ${functionName}`)
    const functionEnd = source.indexOf('\nexport default', functionStart)

    expect(functionStart).toBeGreaterThanOrEqual(0)
    expect(functionEnd).toBeGreaterThan(functionStart)

    const cachedFunction = source.slice(functionStart, functionEnd)

    expect(cachedFunction).toContain("'use cache'")
    expect(cachedFunction).toContain('getEventPageCacheLife(eventPageData?.event, eventPageData?.isDegraded)')
    expect(cachedFunction).toContain('cacheLife(cacheProfile)')
    expect(cachedFunction).toContain('includeMarketSnapshot: cacheProfile.revalidate !== Infinity')
    expect(cachedFunction).toContain('cacheTag(cacheTags.event(slug))')
    expect(cachedFunction).not.toContain('cacheTag(cacheTags.seriesEvents(')
  })

  it('uses the event page cache lifetime for cached public event data', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/lib/event-page-data.ts'), 'utf8')
    const functionStart = source.indexOf('export async function loadEventPagePublicContentData(')
    const functionEnd = source.indexOf('\nexport async function loadEventPageShellData', functionStart)
    const cachedFunction = source.slice(functionStart, functionEnd)

    expect(functionStart).toBeGreaterThanOrEqual(0)
    expect(functionEnd).toBeGreaterThan(functionStart)
    expect(cachedFunction).toContain("'use cache'")
    expect(cachedFunction).toContain('cacheLife(getEventPageCacheLife(event, isDegraded))')
    expect(cachedFunction).toContain('cacheTag(cacheTags.event(eventSlug))')
    expect(cachedFunction).not.toContain('cacheTag(cacheTags.seriesEvents(')
  })
})
