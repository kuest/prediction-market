import { beforeEach, describe, expect, it, mock } from 'bun:test'

import type { Event, EventSeriesEntry } from '@/types'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  cacheLife: mock(),
  cacheTag: mock(),
  event: mock(),
  series: mock(),
  chart: mock(),
  settings: mock(),
  sportsGroup: mock(),
}))

void mock.module('next/cache', () => ({ cacheLife: mocks.cacheLife, cacheTag: mocks.cacheTag }))
void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: {
    getEventBySlug: mocks.event,
    getSeriesEventsBySeriesSlug: mocks.series,
    getLiveChartConfigBySeriesSlug: mocks.chart,
  },
}))
void mock.module('@/lib/ai/market-context-config', () => ({ loadMarketContextSettings: mocks.settings }))
void mock.module('@/lib/sports-event-group', () => ({ resolveSportsEventGroupPayload: mocks.sportsGroup }))
void mock.module('@/lib/theme-settings', () => ({ loadRuntimeThemeState: mock() }))

const { loadEventPagePublicContentData } = await import('@/lib/event-page-data')

const event = {
  id: 'btc-current',
  slug: 'bitcoin-current',
  title: 'Bitcoin up or down',
  series_slug: 'btc-5m',
  status: 'active',
  end_date: '2026-11-15T16:00:00Z',
  created_at: '2026-11-15T15:55:00Z',
  markets: [],
  tags: [],
} as unknown as Event

describe('event page first-load data', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset())
    mocks.event.mockResolvedValue({ data: event, error: null })
    mocks.series.mockResolvedValue({ data: [], error: null })
    mocks.chart.mockResolvedValue({ data: null, error: null })
    mocks.settings.mockResolvedValue({ enabled: true, apiKey: 'configured' })
    mocks.sportsGroup.mockImplementation(async (sourceEvent: Event) => sourceEvent)
  })

  it.each(['resolved', 'archived'] as const)('keeps %s pages independent of the shared series list', async (status) => {
    const archived = { ...event, status }
    mocks.event.mockResolvedValue({ data: archived, error: null })

    const result = await loadEventPagePublicContentData(event.slug, 'en')

    expect(result?.event).toBe(archived)
    expect(result?.seriesEvents.map((entry) => entry.slug)).toEqual([event.slug])
    expect(mocks.series).not.toHaveBeenCalled()
    expect(mocks.chart).toHaveBeenCalledWith('btc-5m', true)
    expect(mocks.cacheTag.mock.calls).toEqual([[`event:${event.slug}`]])
    expect(mocks.cacheLife).toHaveBeenCalledWith({ stale: 300, revalidate: 604_800, expire: 2_592_000 })
  })

  it('loads active navigation and chart data together', async () => {
    const config = { series_slug: 'btc-5m', enabled: true }
    mocks.chart.mockResolvedValue({ data: config, error: null })

    const result = await loadEventPagePublicContentData(event.slug, 'en')

    expect(mocks.series).toHaveBeenCalledTimes(1)
    expect(mocks.series).toHaveBeenCalledWith('btc-5m')
    expect(result?.liveChartConfig).toEqual(config)
    expect(result?.seriesEvents[0]?.slug).toBe(event.slug)
  })

  it('loads only the grouped event series when it differs from the underlying event', async () => {
    mocks.sportsGroup.mockResolvedValue({ ...event, series_slug: 'group-series' })
    mocks.chart.mockImplementation(async (seriesSlug: string) => ({ data: { series_slug: seriesSlug }, error: null }))

    const result = await loadEventPagePublicContentData(event.slug, 'en')

    expect(mocks.series).toHaveBeenCalledTimes(1)
    expect(mocks.series).toHaveBeenCalledWith('group-series')
    expect(result?.liveChartConfig).toEqual({ series_slug: 'group-series' })
    expect(mocks.cacheTag.mock.calls).toEqual([[`event:${event.slug}`]])
  })

  it('keeps the current event while trimming large resolved history from initial HTML', async () => {
    const history: EventSeriesEntry[] = Array.from({ length: 2_880 }, (_, index) => ({
      id: `past-${index}`,
      slug: `past-${index}`,
      status: 'resolved',
      end_date: new Date(Date.parse(event.end_date!) - (index + 1) * 300_000).toISOString(),
      resolved_at: null,
      created_at: event.created_at,
      resolved_direction: index % 2 === 0 ? 'up' : 'down',
    }))
    mocks.series.mockResolvedValue({ data: history, error: null })

    const result = await loadEventPagePublicContentData(event.slug, 'en')

    expect(result?.seriesEvents.length).toBeLessThanOrEqual(11)
    expect(result?.seriesEvents.some((entry) => entry.slug === event.slug)).toBe(true)
    expect(history).toHaveLength(2_880)
  })

  it.each(['series', 'chart'] as const)(
    'keeps the event and the healthy query results when %s fails',
    async (query) => {
      const config = { series_slug: 'btc-5m', enabled: true }
      const next = { ...event, id: 'btc-next', slug: 'bitcoin-next', end_date: '2026-11-15T16:05:00Z' }
      mocks.series.mockResolvedValue({ data: [next], error: null })
      mocks.chart.mockResolvedValue({ data: config, error: null })
      if (query === 'chart') {
        mocks.chart.mockRejectedValueOnce(new Error('Database temporarily unavailable'))
      } else {
        mocks.series.mockResolvedValueOnce({ data: null, error: 'Database temporarily unavailable' })
      }

      const degraded = await loadEventPagePublicContentData(event.slug, 'en')
      expect(degraded?.event).toBe(event)
      expect(degraded?.liveChartConfig).toEqual(query === 'chart' ? null : config)
      expect(degraded?.seriesEvents.some((entry) => entry.slug === event.slug)).toBe(true)
      expect(degraded?.seriesEvents.some((entry) => entry.slug === next.slug)).toBe(query === 'chart')
      expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: 60, expire: 3660 })

      const result = await loadEventPagePublicContentData(event.slug, 'en')
      expect(result?.liveChartConfig).toEqual(config)
      expect(result?.seriesEvents.some((entry) => entry.slug === next.slug)).toBe(true)
      expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: 60, expire: 3660 })
    },
  )
})
