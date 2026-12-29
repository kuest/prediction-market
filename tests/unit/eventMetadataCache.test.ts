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
    'keeps successful %s route/title/tags on a bounded weekly policy',
    async (status) => {
      mocks.select.mockReturnValueOnce(queryResult([{ ...event, status, tag_slugs: ['crypto'] }]))
      expect((await EventRepository.getEventRouteBySlug(event.slug)).data).toMatchObject({
        id: event.id,
        title: event.title,
        status,
        tags: [{ slug: 'crypto' }],
      })
      expect(mocks.select).toHaveBeenCalledTimes(1)
      expect(mocks.cacheLife).toHaveBeenLastCalledWith(RESOLVED_EVENT_PAGE_CACHE_LIFE)
      expect(mocks.cacheTag.mock.calls).toEqual([[cacheTags.event(event.slug)]])
    },
  )

  it('keeps active metadata on its existing default policy', async () => {
    mocks.select.mockReturnValueOnce(queryResult([{ ...event, status: 'active' }]))
    expect((await EventRepository.getEventRouteBySlug(event.slug)).data?.title).toBe(event.title)
    expect(mocks.cacheLife).not.toHaveBeenCalled()
  })

  it('does not cache a transient title failure and preserves confirmed missing route policy', async () => {
    mocks.select.mockImplementationOnce(() => {
      throw new Error('Database unavailable')
    })
    expect((await EventRepository.getLocalizedEventTitleById(event.id, event.slug, 'pt', true)).error).toBeString()
    expect(mocks.cacheLife).not.toHaveBeenCalled()
    mocks.select.mockReturnValueOnce(queryResult([]))
    expect((await EventRepository.getEventRouteBySlug(event.slug)).data).toBeNull()
    expect(mocks.cacheLife).toHaveBeenLastCalledWith(PUBLIC_EVENT_PAGE_CACHE_LIFE)
    mocks.select.mockReturnValueOnce(queryResult([event]))
    expect((await EventRepository.getEventRouteBySlug(event.slug)).data?.status).toBe('resolved')
    expect(mocks.cacheLife).toHaveBeenLastCalledWith(RESOLVED_EVENT_PAGE_CACHE_LIFE)
  })

  it('tags localized titles including fallback text and invalidates only translations actually written', async () => {
    mocks.select.mockReturnValueOnce(queryResult([]))
    expect(await EventRepository.getLocalizedEventTitleById(event.id, event.slug, 'pt', true)).toEqual({
      data: null,
      error: null,
    })
    expect(mocks.cacheTag.mock.calls).toEqual([
      [cacheTags.event(event.slug), cacheTags.eventTranslation(event.id, 'pt')],
    ])
    expect(mocks.cacheLife).toHaveBeenLastCalledWith(RESOLVED_EVENT_PAGE_CACHE_LIFE)
    invalidateEventTranslations([])
    expect(mocks.revalidateTag).not.toHaveBeenCalled()
    invalidateEventTranslations([{ event_id: event.id, locale: 'pt' }])
    expect(mocks.revalidateTag.mock.calls).toEqual([[cacheTags.eventTranslation(event.id, 'pt'), { expire: 0 }]])
    mocks.select.mockReturnValueOnce(
      queryResult([{ event_id: event.id, title: 'Bitcoin sobe ou desce', source_hash: 'hash' }]),
    )
    expect((await EventRepository.getLocalizedEventTitleById(event.id, event.slug, 'pt', true)).data).toBe(
      'Bitcoin sobe ou desce',
    )
  })

  it('logs Bun and SQLSTATE codes without leaking database messages or parameters', async () => {
    const logError = spyOn(console, 'error').mockImplementation(() => {})
    const cause = Object.assign(new Error('sensitive database connection details'), {
      code: 'ERR_POSTGRES_SERVER_ERROR',
      errno: '57014',
    })
    try {
      mocks.select.mockImplementationOnce(() => {
        throw new Error('query, parameters and credentials', { cause })
      })
      expect((await EventRepository.getLiveChartConfigBySeriesSlug('btc-15m', true)).error).toBeString()
      expect(logError.mock.calls).toEqual([
        [
          'Database operation failed',
          {
            operation: 'getLiveChartConfigBySeriesSlug',
            durationMs: expect.any(Number),
            code: 'ERR_POSTGRES_SERVER_ERROR',
            sqlstate: '57014',
            category: 'timeout',
            bunVersion: process.versions.bun,
          },
        ],
      ])
    } finally {
      logError.mockRestore()
    }
  })
})
