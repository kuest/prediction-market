import { beforeEach, describe, expect, it, mock } from 'bun:test'

import type { Event } from '@/types'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  cacheLife: mock(),
  cacheTag: mock(),
  event: mock(),
  series: mock(),
  chart: mock(),
  settings: mock(),
  sportsGroup: mock(),
  route: mock(),
  title: mock(),
  canonicalSports: mock(),
  theme: mock(),
}))

void mock.module('next/cache', () => ({ cacheLife: mocks.cacheLife, cacheTag: mocks.cacheTag }))
void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: {
    getEventBySlug: mocks.event,
    getEventRouteBySlug: mocks.route,
    getLocalizedEventTitleById: mocks.title,
    getCanonicalEventSlugBySportsPath: mocks.canonicalSports,
    getSeriesEventsBySeriesSlug: mocks.series,
    getLiveChartConfigBySeriesSlug: mocks.chart,
  },
}))
void mock.module('@/lib/ai/market-context-config', () => ({ loadMarketContextSettings: mocks.settings }))
void mock.module('@/lib/sports-event-group', () => ({ resolveSportsEventGroupPayload: mocks.sportsGroup }))
void mock.module('@/lib/theme-settings', () => ({ loadRuntimeThemeState: mocks.theme }))

const {
  loadEventPagePublicContentData,
  getEventRouteBySlug,
  loadEventPageShellData,
  resolveCanonicalEventSlugFromSportsPath,
} = await import('@/lib/event-page-data')

const event = {
  id: 'btc-current',
  slug: 'bitcoin-current',
  title: 'Bitcoin up or down',
  series_slug: 'btc-5m',
  status: 'active',
  total_markets_count: 1,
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
    mocks.route.mockResolvedValue({
      data: { id: event.id, slug: event.slug, title: event.title, status: event.status },
      error: null,
    })
    mocks.title.mockResolvedValue({ data: null, error: null })
    mocks.theme.mockResolvedValue({ site: { name: 'Kuest' } })
    mocks.canonicalSports.mockResolvedValue({ data: { slug: 'match' }, error: null })
    mocks.sportsGroup.mockImplementation(async (sourceEvent: Event) => sourceEvent)
  })

  it.each(['resolved', 'archived'] as const)('keeps %s pages independent of the shared series list', async (status) => {
    const archived = { ...event, status }
    mocks.event.mockResolvedValue({ data: archived, error: null })

    const result = await loadEventPagePublicContentData(event.slug, 'en')

    expect(result?.event).toBe(archived)
    expect(mocks.event).toHaveBeenCalledWith(event.slug, '', 'en', 'page', expect.any(Function))
    expect(result?.seriesEvents.map((entry) => entry.slug)).toEqual([event.slug])
    expect(mocks.series).not.toHaveBeenCalled()
    expect(mocks.chart).toHaveBeenCalledWith('btc-5m', true)
    expect(mocks.cacheTag.mock.calls).toEqual([[`event:${event.slug}`]])
    expect(mocks.cacheLife).toHaveBeenCalledWith({ stale: 300, revalidate: Infinity, expire: Infinity })
  })

  it('keeps active pages independent of series navigation while loading chart configuration', async () => {
    const config = { series_slug: 'btc-5m', enabled: true }
    mocks.chart.mockResolvedValue({ data: config, error: null })

    const result = await loadEventPagePublicContentData(event.slug, 'en')

    expect(mocks.series).not.toHaveBeenCalled()
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: Infinity, expire: Infinity })
    expect(result?.liveChartConfig).toEqual(config)
    expect(result?.seriesEvents[0]?.slug).toBe(event.slug)
  })

  it('loads only the grouped event series when it differs from the underlying event', async () => {
    mocks.sportsGroup.mockResolvedValue({ ...event, series_slug: 'group-series' })
    mocks.chart.mockImplementation(async (seriesSlug: string) => ({ data: { series_slug: seriesSlug }, error: null }))

    const result = await loadEventPagePublicContentData(event.slug, 'en')

    expect(mocks.series).not.toHaveBeenCalled()
    expect(result?.liveChartConfig).toEqual({ series_slug: 'group-series' })
    expect(mocks.cacheTag.mock.calls).toEqual([[`event:${event.slug}`]])
  })

  it.each(['active', 'resolved', 'archived'] as const)(
    'does not degrade %s multi-market events through unused chart configuration',
    async (status) => {
      const grouped = { ...event, status, total_markets_count: 2 }
      mocks.event.mockResolvedValue({ data: grouped, error: null })
      mocks.chart.mockRejectedValue(new Error('Database temporarily unavailable'))

      const result = await loadEventPagePublicContentData(event.slug, 'en')

      expect(result?.event).toBe(grouped)
      expect(result?.isDegraded).toBe(false)
      expect(result?.liveChartConfig).toBeNull()
      expect(result?.seriesEvents.map((entry) => entry.slug)).toEqual([event.slug])
      expect(mocks.chart).not.toHaveBeenCalled()
      expect(mocks.cacheLife).toHaveBeenLastCalledWith({
        stale: status === 'active' ? 60 : 300,
        revalidate: Infinity,
        expire: Infinity,
      })
    },
  )

  it('keeps a single-market event on the on-change policy from creation through resolution', async () => {
    const config = { series_slug: event.series_slug, enabled: true }
    mocks.chart.mockResolvedValue({ data: config, error: null })

    for (const status of ['active', 'active', 'resolved'] as const) {
      mocks.event.mockResolvedValue({ data: { ...event, status }, error: null })
      const result = await loadEventPagePublicContentData(event.slug, 'en')
      expect(result?.event.status).toBe(status)
      expect(result?.liveChartConfig).toEqual(config)
      expect(mocks.cacheLife).toHaveBeenLastCalledWith({
        stale: status === 'active' ? 60 : 300,
        revalidate: Infinity,
        expire: Infinity,
      })
    }
  })

  it.each(['resolved', 'archived'] as const)(
    'retries %s single-market chart configuration without minute-by-minute regeneration',
    async (status) => {
      mocks.event.mockResolvedValue({ data: { ...event, status }, error: null })
      mocks.chart.mockRejectedValueOnce(new Error('Database temporarily unavailable'))
      const partial = await loadEventPagePublicContentData(event.slug, 'en')
      expect(partial?.isDegraded).toBe(true)
      expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: 900, expire: 3_660 })
      const recovered = await loadEventPagePublicContentData(event.slug, 'en')
      expect(recovered?.isDegraded).toBe(false)
      expect(mocks.chart).toHaveBeenLastCalledWith(event.series_slug, true)
      expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 300, revalidate: Infinity, expire: Infinity })
    },
  )

  it('tags localized content without invalidating English pages for a translation write', async () => {
    await loadEventPagePublicContentData(event.slug, 'pt')
    expect(mocks.cacheTag.mock.calls).toEqual([[`event:${event.slug}`], [`event-translation:${event.id}:pt`]])
    mocks.cacheTag.mockClear()
    await loadEventPagePublicContentData(event.slug, 'en')
    expect(mocks.cacheTag.mock.calls).toEqual([[`event:${event.slug}`]])
  })

  it('uses the short retry policy for missing event data', async () => {
    mocks.event.mockResolvedValueOnce({ data: null, error: 'Event not found' })
    expect(await loadEventPagePublicContentData(event.slug, 'en')).toBeNull()
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: 60, expire: 3_660 })
    mocks.event.mockResolvedValueOnce({ data: null, error: 'Database temporarily unavailable' })
    await expect(loadEventPagePublicContentData(event.slug, 'en')).rejects.toThrow('Failed to load event content')
  })

  it('distinguishes actual missing routes/titles from transient data failures', async () => {
    mocks.route.mockResolvedValueOnce({ data: null, error: 'Event not found' })
    expect(await getEventRouteBySlug(event.slug)).toBeNull()
    mocks.route.mockResolvedValueOnce({ data: null, error: 'Database temporarily unavailable' })
    await expect(getEventRouteBySlug(event.slug)).rejects.toThrow('Failed to load event route')
    mocks.route.mockResolvedValueOnce({ data: null, error: 'Event not found' })
    expect((await loadEventPageShellData(event.slug, 'en')).title).toBeNull()
    mocks.title.mockResolvedValueOnce({ data: null, error: 'Database temporarily unavailable' })
    await expect(loadEventPageShellData(event.slug, 'pt')).rejects.toThrow('Failed to load event title')
    mocks.canonicalSports.mockResolvedValueOnce({ data: null, error: 'Event not found' })
    expect(await resolveCanonicalEventSlugFromSportsPath('soccer', 'match')).toBeNull()
    mocks.canonicalSports.mockResolvedValueOnce({ data: null, error: 'Database temporarily unavailable' })
    await expect(resolveCanonicalEventSlugFromSportsPath('soccer', 'match')).rejects.toThrow(
      'Failed to resolve sports event route',
    )
  })

  it('shares the route row for metadata and only loads a localized title when needed', async () => {
    expect((await loadEventPageShellData(event.slug, 'en', 'winner')).title).toBe(event.title)
    expect(mocks.route).toHaveBeenCalledWith(event.slug, undefined, 'winner')
    expect(mocks.title).not.toHaveBeenCalled()

    expect((await loadEventPageShellData(event.slug, 'pt', 'winner')).title).toBe(event.title)
    expect(mocks.title).toHaveBeenCalledWith(event.id, event.slug, 'pt', false)
    mocks.title.mockResolvedValueOnce({ data: 'Bitcoin sobe ou desce', error: null })
    expect((await loadEventPageShellData(event.slug, 'pt')).title).toBe('Bitcoin sobe ou desce')
  })

  it('retains the event and avoids a duplicate chart lookup after the repository chart fails', async () => {
    mocks.event.mockImplementationOnce(async (_slug, _userId, _locale, _scope, onLiveChartError) => {
      onLiveChartError()
      return { data: { ...event, status: 'resolved' }, error: null }
    })
    const degraded = await loadEventPagePublicContentData(event.slug, 'en')
    expect(degraded?.event.slug).toBe(event.slug)
    expect(degraded?.isDegraded).toBe(true)
    expect(degraded?.liveChartConfig).toBeNull()
    expect(mocks.chart).not.toHaveBeenCalled()
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: 900, expire: 3_660 })
    mocks.chart.mockResolvedValueOnce({ data: { enabled: true }, error: null })
    expect((await loadEventPagePublicContentData(event.slug, 'en'))?.isDegraded).toBe(false)
    expect(mocks.chart).toHaveBeenCalledTimes(1)
  })

  it('uses the short retry policy when chart config fails and recovers on a later load', async () => {
    const config = { series_slug: 'btc-5m', enabled: true }
    mocks.chart.mockResolvedValue({ data: config, error: null })
    mocks.chart.mockRejectedValueOnce(new Error('Database temporarily unavailable'))

    const degraded = await loadEventPagePublicContentData(event.slug, 'en')
    expect(degraded?.event).toBe(event)
    expect(degraded?.liveChartConfig).toBeNull()
    expect(degraded?.isDegraded).toBe(true)
    expect(degraded?.seriesEvents.map((entry) => entry.slug)).toEqual([event.slug])
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: 60, expire: 3_660 })

    const result = await loadEventPagePublicContentData(event.slug, 'en')
    expect(result?.liveChartConfig).toEqual(config)
    expect(result?.isDegraded).toBe(false)
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: Infinity, expire: Infinity })
  })

  it('retries short-lived partial sports pages after a group load fails', async () => {
    const sports = { ...event, status: 'resolved', sports_sport_slug: 'soccer' }
    mocks.event.mockResolvedValue({ data: sports, error: null })
    mocks.sportsGroup.mockImplementationOnce(
      async (sourceEvent: Event, _locale: string, options: { onLoadError: () => void }) => {
        options.onLoadError()
        return sourceEvent
      },
    )

    const partial = await loadEventPagePublicContentData(event.slug, 'en')
    expect(partial?.isDegraded).toBe(true)
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: 60, expire: 3_660 })

    const recovered = await loadEventPagePublicContentData(event.slug, 'en')
    expect(recovered?.isDegraded).toBe(false)
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 300, revalidate: 604_800, expire: 2_592_000 })
  })

  it('keeps rendered sports score data on the existing active cache policy', async () => {
    mocks.sportsGroup.mockResolvedValue({ ...event, sports_teams: [{ name: 'Home' }] })
    await loadEventPagePublicContentData(event.slug, 'en')
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 60, revalidate: 60, expire: 3_660 })
  })
})
