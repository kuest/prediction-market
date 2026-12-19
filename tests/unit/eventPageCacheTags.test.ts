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

  it('less often regenerates active standalone pages without changing client-side staleness', () => {
    expect(getEventPageCacheLife({ status: 'active', main_tag: 'politics' })).toEqual({
      ...PUBLIC_EVENT_PAGE_CACHE_LIFE,
      revalidate: 300,
    })
  })

  it.each([
    { series_slug: 'btc-up-or-down-15m' },
    { series_recurrence: '15m' },
    { has_live_chart: true },
    { sports_event_id: 'game-id' },
    { sports_event_slug: 'game-slug' },
    { sports_sport_slug: 'nba' },
    { sports_series_slug: 'basketball' },
    { sports_section: 'props' as const },
    { sports_live: true },
    { main_tag: 'sports' },
  ])('keeps the short interval for time-sensitive events (%o)', (overrides) => {
    expect(getEventPageCacheLife({ status: 'active', main_tag: 'other', ...overrides })).toBe(
      PUBLIC_EVENT_PAGE_CACHE_LIFE,
    )
  })

  it('keeps the existing cache for missing, draft and final events', () => {
    expect(getEventPageCacheLife()).toBe(PUBLIC_EVENT_PAGE_CACHE_LIFE)
    expect(getEventPageCacheLife({ status: 'draft', main_tag: 'other' })).toBe(PUBLIC_EVENT_PAGE_CACHE_LIFE)
    for (const status of ['resolved', 'archived'] as const) {
      expect(getEventPageCacheLife({ status, main_tag: 'crypto', series_slug: 'btc-up-or-down-15m' })).toBe(
        RESOLVED_EVENT_PAGE_CACHE_LIFE,
      )
    }
  })

  it.each(cachedEventPages)('tags $functionName with its event slug', ({ functionName, path }) => {
    const source = readFileSync(resolve(process.cwd(), path), 'utf8')
    const functionStart = source.indexOf(`async function ${functionName}`)
    const functionEnd = source.indexOf('\nexport default', functionStart)

    expect(functionStart).toBeGreaterThanOrEqual(0)
    expect(functionEnd).toBeGreaterThan(functionStart)

    const cachedFunction = source.slice(functionStart, functionEnd)

    expect(cachedFunction).toContain("'use cache'")
    expect(cachedFunction).toContain('cacheLife(getEventPageCacheLife(eventPageData?.event))')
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
    expect(cachedFunction).toContain('cacheLife(getEventPageCacheLife(event))')
    expect(cachedFunction).toContain('cacheTag(cacheTags.event(eventSlug))')
    expect(cachedFunction).not.toContain('cacheTag(cacheTags.seriesEvents(')
  })
})
