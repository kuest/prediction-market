import { beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'

import { cacheTags } from '@/lib/cache-tags'
import { PUBLIC_EVENT_PAGE_CACHE_LIFE, RESOLVED_EVENT_PAGE_CACHE_LIFE } from '@/lib/event-page-cache'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  cacheLife: mock(),
  cacheTag: mock(),
  revalidateTag: mock(),
  select: mock(),
}))

void mock.module('next/cache', () => ({
  cacheLife: mocks.cacheLife,
  cacheTag: mocks.cacheTag,
  revalidateTag: mocks.revalidateTag,
}))
void mock.module('@/lib/drizzle', () => ({ db: { select: mocks.select } }))
void mock.module('@/lib/db/queries/sports-menu', () => ({ getSportsSlugResolverFromDb: mock() }))
void mock.module('@/lib/clob-event-prices', () => ({
  fetchOutcomePrices: mock(),
  EVENT_PRICES_TIMEOUT_MS: 2_000,
  isPrerenderAbortError: () => false,
}))

const { EventRepository } = await import('@/lib/db/queries/event')
const { invalidateEventTranslations } = await import('@/lib/translations/cache')

function queryResult<T>(result: T) {
  const query = {
    from: () => query,
    leftJoin: () => query,
    innerJoin: () => query,
    where: () => query,
    limit: () => query,
    then: (resolve: (value: T) => unknown) => Promise.resolve(result).then(resolve),
  }
  return query
}

const event = {
  id: 'btc',
  slug: 'bitcoin-round',
  title: 'Bitcoin up or down',
  series_slug: 'btc-15m',
  status: 'resolved',
}

describe('cached metadata and chart diagnostics', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset())
  })

  it.each(['resolved', 'archived'] as const)(
    'keeps successful %s metadata on a bounded weekly policy',
    async (status) => {
      mocks.select.mockReturnValueOnce(queryResult([{ ...event, status }]))
      expect(await EventRepository.getEventTitleBySlug(event.slug, 'en')).toEqual({
        data: { title: event.title },
        error: null,
      })
      expect(mocks.cacheLife).toHaveBeenLastCalledWith(RESOLVED_EVENT_PAGE_CACHE_LIFE)
      expect(mocks.cacheTag.mock.calls).toEqual([[cacheTags.event(event.slug)]])

      mocks.cacheLife.mockClear()
      mocks.select.mockReturnValueOnce(queryResult([{ ...event, status }])).mockReturnValueOnce(queryResult([]))
      expect((await EventRepository.getEventRouteBySlug(event.slug)).data?.status).toBe(status)
      expect(mocks.cacheLife).toHaveBeenLastCalledWith(RESOLVED_EVENT_PAGE_CACHE_LIFE)
    },
  )

  it('keeps active metadata on its existing default policy', async () => {
    mocks.select.mockReturnValueOnce(queryResult([{ ...event, status: 'active' }]))
    expect((await EventRepository.getEventTitleBySlug(event.slug, 'en')).data?.title).toBe(event.title)
    expect(mocks.cacheLife).not.toHaveBeenCalled()
    mocks.select.mockReturnValueOnce(queryResult([{ ...event, status: 'active' }])).mockReturnValueOnce(queryResult([]))
    expect((await EventRepository.getEventRouteBySlug(event.slug)).data?.status).toBe('active')
    expect(mocks.cacheLife).not.toHaveBeenCalled()
  })

  it('lets transient title and ordinary route failures recover with a short policy', async () => {
    mocks.select.mockReturnValueOnce(queryResult([]))
    expect((await EventRepository.getEventTitleBySlug(event.slug, 'en')).data).toBeNull()
    expect(mocks.cacheLife).toHaveBeenLastCalledWith(PUBLIC_EVENT_PAGE_CACHE_LIFE)
    mocks.select.mockReturnValueOnce(queryResult([])).mockReturnValueOnce(queryResult([]))
    expect((await EventRepository.getEventRouteBySlug(event.slug)).data).toBeNull()
    expect(mocks.cacheLife).toHaveBeenLastCalledWith(PUBLIC_EVENT_PAGE_CACHE_LIFE)
    mocks.select.mockReturnValueOnce(queryResult([event])).mockReturnValueOnce(queryResult([]))
    expect((await EventRepository.getEventRouteBySlug(event.slug)).data?.status).toBe('resolved')
    expect(mocks.cacheLife).toHaveBeenLastCalledWith(RESOLVED_EVENT_PAGE_CACHE_LIFE)
  })

  it('tags localized titles including fallback text and invalidates only translations actually written', async () => {
    mocks.select.mockReturnValueOnce(queryResult([event])).mockReturnValueOnce(queryResult([]))
    expect((await EventRepository.getEventTitleBySlug(event.slug, 'pt')).data?.title).toBe(event.title)
    expect(mocks.cacheTag.mock.calls).toEqual([
      [cacheTags.event(event.slug)],
      [cacheTags.eventTranslation(event.id, 'pt')],
    ])
    invalidateEventTranslations([])
    expect(mocks.revalidateTag).not.toHaveBeenCalled()
    invalidateEventTranslations([{ event_id: event.id, locale: 'pt' }])
    expect(mocks.revalidateTag.mock.calls).toEqual([[cacheTags.eventTranslation(event.id, 'pt'), { expire: 0 }]])
    mocks.select
      .mockReturnValueOnce(queryResult([event]))
      .mockReturnValueOnce(queryResult([{ event_id: event.id, title: 'Bitcoin sobe ou desce', source_hash: 'hash' }]))
    expect((await EventRepository.getEventTitleBySlug(event.slug, 'pt')).data?.title).toBe('Bitcoin sobe ou desce')
  })

  it('logs Bun and SQLSTATE codes without leaking database messages or parameters', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const cause = Object.assign(new Error('sensitive database connection details'), {
      code: 'ERR_POSTGRES_SERVER_ERROR',
      errno: '57014',
    })
    try {
      mocks.select.mockImplementationOnce(() => {
        throw new Error('query, parameters and credentials', { cause })
      })
      expect((await EventRepository.getLiveChartConfigBySeriesSlug('btc-15m', true)).error).toBeString()
      expect(warn.mock.calls).toEqual([
        [
          'Event live chart query failed:',
          { seriesSlug: 'btc-15m', code: 'ERR_POSTGRES_SERVER_ERROR', sqlState: '57014' },
        ],
      ])
    } finally {
      warn.mockRestore()
    }
  })
})
