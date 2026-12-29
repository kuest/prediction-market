import type { SQL } from 'drizzle-orm'

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { PgDialect, QueryBuilder } from 'drizzle-orm/pg-core'
import { createHash } from 'node:crypto'

import { event_live_chart_configs, markets } from '@/lib/db/schema/events/tables'
import { PUBLIC_EVENT_PAGE_CACHE_LIFE, RESOLVED_EVENT_PAGE_CACHE_LIFE } from '@/lib/event-page-cache'
import { buildSportsSlugResolver } from '@/lib/sports-slug-mapping'

import { hoisted, stubGlobal, unstubAllGlobals } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  select: mock(),
  findFirst: mock(),
  findMany: mock(),
  cacheLife: mock(),
  cacheTag: mock(),
  sportsResolver: mock(),
  outcomePrices: mock(),
}))

void mock.module('next/cache', () => ({ cacheLife: mocks.cacheLife, cacheTag: mocks.cacheTag }))
void mock.module('@/lib/drizzle', () => ({
  db: { select: mocks.select, query: { events: { findFirst: mocks.findFirst, findMany: mocks.findMany } } },
}))
void mock.module('@/lib/db/queries/sports-menu', () => ({ getSportsSlugResolverFromDb: mocks.sportsResolver }))
void mock.module('@/lib/clob-event-prices', () => ({
  fetchOutcomePrices: mocks.outcomePrices,
  EVENT_PRICES_TIMEOUT_MS: 2_000,
  isPrerenderAbortError: () => false,
}))

const { EventRepository } = await import('@/lib/db/queries/event')

function queryResult<T>(result: Promise<T>, onStart = () => {}) {
  const query = {
    from: () => query,
    leftJoin: () => query,
    innerJoin: () => query,
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    offset: () => query,
    then: (resolve: (value: T) => unknown, reject: (error: unknown) => unknown) => {
      onStart()
      return result.then(resolve, reject)
    },
  }
  return query
}

function nextTask() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
const createdAt = new Date('2026-11-15T00:00:00Z')

describe('event repository first-load queries', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset())
    mocks.sportsResolver.mockResolvedValue(buildSportsSlugResolver([]))
    mocks.outcomePrices.mockResolvedValue(new Map())
  })

  afterEach(() => {
    unstubAllGlobals()
  })

  it('loads market states and winning outcomes together and retains full series history', async () => {
    const pendingMarkets = Promise.withResolvers<Array<{ event_id: string; is_resolved: boolean }>>()
    let marketsStarted = false
    let winnersStarted = false
    const rows = Array.from({ length: 30 }, (_, index) => ({
      id: `event-${index}`,
      slug: `round-${index}`,
      status: 'active',
      end_date: createdAt,
      resolved_at: null,
      created_at: createdAt,
      sports_sport_slug: null,
      sports_series_slug: null,
      sports_tags: null,
    }))
    mocks.select
      .mockReturnValueOnce(queryResult(Promise.resolve(rows)))
      .mockReturnValueOnce(
        queryResult(pendingMarkets.promise, () => {
          marketsStarted = true
        }),
      )
      .mockReturnValueOnce(
        queryResult(Promise.resolve([{ event_id: 'event-0', outcome_text: 'Up' }]), () => {
          winnersStarted = true
        }),
      )

    const pending = EventRepository.getSeriesEventsBySeriesSlug('btc-up-or-down-5m')
    try {
      await nextTask()
      expect(marketsStarted).toBe(true)
      expect(winnersStarted).toBe(true)
    } finally {
      pendingMarkets.resolve(rows.map((row) => ({ event_id: row.id, is_resolved: true })))
    }

    const result = await pending
    expect(result.error).toBeNull()
    expect(result.data).toHaveLength(30)
    expect(result.data?.[0]).toMatchObject({ slug: 'round-0', status: 'resolved', resolved_direction: 'up' })
    expect(mocks.sportsResolver).not.toHaveBeenCalled()
    expect(mocks.cacheLife).toHaveBeenCalledWith(PUBLIC_EVENT_PAGE_CACHE_LIFE)
    expect(mocks.cacheTag).toHaveBeenCalledWith(
      'series-events:btc-up-or-down-5m',
      'series-events:visibility',
      'sports:menu:structure',
    )
    expect(mocks.cacheTag.mock.calls.flat()).not.toContain('events:list')
  })

  it('loads route, original title and tag slugs in one query', async () => {
    mocks.select.mockReturnValueOnce(
      queryResult(
        Promise.resolve([
          { id: 'btc', slug: 'bitcoin-round', title: 'Bitcoin', series_slug: 'btc-5m', tag_slugs: ['crypto'] },
        ]),
      ),
    )
    expect((await EventRepository.getEventRouteBySlug('bitcoin-round')).data).toMatchObject({
      id: 'btc',
      slug: 'bitcoin-round',
      title: 'Bitcoin',
      series_slug: 'btc-5m',
      sports_sport_slug: null,
      tags: [{ slug: 'crypto' }],
    })
    expect(mocks.select).toHaveBeenCalledTimes(1)
    expect(mocks.select.mock.calls[0]?.[0]).toHaveProperty('tag_slugs')
  })

  it.each([
    ['["up-or-down","crypto","bitcoin","15m"]', ['up-or-down', 'crypto', 'bitcoin', '15m']],
    ['[]', []],
  ])('decodes the route tag JSON text without an extra query (%s)', async (tagSlugs, expected) => {
    mocks.select.mockReturnValueOnce(
      queryResult(Promise.resolve([{ id: 'btc', slug: 'bitcoin-round', title: 'Bitcoin', tag_slugs: tagSlugs }])),
    )
    const result = await EventRepository.getEventRouteBySlug('bitcoin-round', 'alias')
    expect(result.error).toBeNull()
    expect(result.data?.tags).toEqual((expected as string[]).map((slug) => ({ slug })))
    expect(mocks.select).toHaveBeenCalledTimes(1)
  })

  it('tags matching grouped sports market owners and retries absent market validation', async () => {
    const slug = 'match-event'
    const event = { slug, market_event_slug: 'match-auxiliary', status: 'resolved' }
    let roundTrips = 0
    function routeQuery(row: typeof event | { slug: string; market_event_slug: null; status: string }) {
      mocks.select
        .mockReturnValueOnce(
          queryResult(Promise.resolve([]), () => {
            throw new Error('Direct existence query must stay in SQL')
          }),
        )
        .mockReturnValueOnce(
          queryResult(Promise.resolve([]), () => {
            throw new Error('Group existence query must stay in SQL')
          }),
        )
        .mockReturnValueOnce(
          queryResult(Promise.resolve([row]), () => {
            roundTrips++
          }),
        )
    }
    routeQuery(event)
    expect((await EventRepository.getEventRouteBySlug(slug, undefined, 'aux-market')).data?.market_exists).toBe(true)
    expect(mocks.cacheTag).toHaveBeenCalledWith('event:match-auxiliary')
    expect(mocks.cacheLife).toHaveBeenLastCalledWith(RESOLVED_EVENT_PAGE_CACHE_LIFE)
    routeQuery({ ...event, market_event_slug: null })
    expect((await EventRepository.getEventRouteBySlug(slug, undefined, 'invalid-market')).data?.market_exists).toBe(
      false,
    )
    expect(mocks.cacheLife).toHaveBeenLastCalledWith(PUBLIC_EVENT_PAGE_CACHE_LIFE)
    expect(roundTrips).toBe(2)
  })

  it('does not assign an alias cache lifetime on transient errors, then caches recovery', async () => {
    const slug = 'btc-updown-15m-1793623500'
    mocks.select
      .mockImplementationOnce(() => {
        throw new Error('Database temporarily unavailable')
      })
      .mockReturnValueOnce(
        queryResult(
          Promise.resolve([
            { id: 'btc', slug, series_slug: 'btc-up-or-down-15m', status: 'resolved', total_markets_count: 1 },
          ]),
        ),
      )

    expect((await EventRepository.getEventRouteBySlug(slug, 'alias')).error).toBeTruthy()
    expect(mocks.cacheLife).not.toHaveBeenCalled()
    expect((await EventRepository.getEventRouteBySlug(slug, 'alias')).data?.status).toBe('resolved')
    expect(mocks.cacheLife).toHaveBeenLastCalledWith('max')
  })

  it('keeps non-final alias decisions on a short cache profile and ordinary route loading unchanged', async () => {
    const slug = 'btc-updown-15m-1793623500'
    const event = { id: 'btc', slug, series_slug: 'btc-up-or-down-15m', status: 'active', total_markets_count: 1 }
    mocks.select
      .mockReturnValueOnce(queryResult(Promise.resolve([event])))
      .mockReturnValueOnce(queryResult(Promise.resolve([event])))
    await EventRepository.getEventRouteBySlug(slug, 'alias')
    expect(mocks.cacheLife).toHaveBeenLastCalledWith({ stale: 30, revalidate: 15, expire: 30 })
    mocks.cacheLife.mockClear()
    await EventRepository.getEventRouteBySlug(slug)
    expect(mocks.cacheLife).not.toHaveBeenCalled()
  })

  it('keeps real live prices while avoiding the sports menu for crypto events', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'btc',
      slug: 'bitcoin-round',
      title: 'Bitcoin up or down',
      created_at: createdAt,
      updated_at: createdAt,
      series_slug: 'btc-5m',
      eventTags: [],
      markets: [
        {
          condition_id: 'condition-1',
          title: 'Up or down',
          slug: 'up-or-down',
          icon_repair_at: createdAt,
          icon_repair_attempts: 2,
          condition: { outcomes: [{ token_id: 'up-token', outcome_index: 0, outcome_text: 'Up' }] },
        },
      ],
    })
    mocks.select.mockReturnValue(queryResult(Promise.resolve([])))
    mocks.outcomePrices.mockResolvedValue(new Map([['up-token', { buy: 0.43, sell: 0.41 }]]))
    stubGlobal(
      'fetch',
      mock(async () => Response.json([{ token_id: 'up-token', price: '0.42', side: 'BUY' }])),
    )

    const result = await EventRepository.getEventBySlug('bitcoin-round', '', 'en')

    expect(result.error).toBeNull()
    expect(mocks.sportsResolver).not.toHaveBeenCalled()
    expect(result.data?.markets[0]).not.toHaveProperty('icon_repair_at')
    expect(result.data?.markets[0]).not.toHaveProperty('icon_repair_attempts')
    expect(result.data?.markets[0]?.outcomes[0]).toMatchObject({
      buy_price: 0.43,
      sell_price: 0.41,
      last_trade_price: 0.42,
    })
  })

  it('projects page metadata and combines localized fields while using persisted settlement prices', async () => {
    const slug = 'btc-updown-15m-1792299600'
    const source = {
      id: 'btc',
      slug,
      title: 'Bitcoin up or down',
      status: 'resolved',
      rules: 'Original rules',
      additional_context: 'Original context',
      created_at: createdAt,
      updated_at: createdAt,
      series_slug: 'btc-5m',
      eventTags: [
        {
          tag: { id: 7, name: 'Crypto', slug: 'crypto', translations: [{ name: 'Krypto' }] },
        },
      ],
      markets: [
        {
          condition_id: 'condition-1',
          title: 'Up or down',
          slug,
          is_resolved: true,
          metadata: JSON.stringify({ mirror_resolution_type: 'chainlink', accepting_orders: false }),
          condition: {
            payout_denominator: 1,
            payout_numerators: [1, 0],
            outcomes: [
              { token_id: 'up-token', outcome_index: 0, outcome_text: 'Up', payout_value: 1 },
              { token_id: 'down-token', outcome_index: 1, outcome_text: 'Down', payout_value: 0 },
            ],
          },
        },
      ],
    }
    mocks.findFirst.mockResolvedValue(source)
    function hash(value: string) {
      return createHash('sha256').update(value).digest('hex')
    }
    mocks.select
      .mockReturnValueOnce(
        queryResult(
          Promise.resolve([
            {
              event_id: source.id,
              title: 'Bitcoin hoch oder runter',
              additional_context: ' Übersetzter Kontext ',
              additional_context_source_hash: hash(source.additional_context),
              rules: ' Übersetzte Regeln ',
              rules_source_hash: hash(source.rules),
            },
          ]),
        ),
      )
      .mockReturnValueOnce(queryResult(Promise.resolve([{ series_slug: 'btc-5m', enabled: true }])))
    mocks.outcomePrices.mockResolvedValue(new Map())
    stubGlobal(
      'fetch',
      mock(async () =>
        Response.json([
          { token_id: 'up-token', price: '0.97' },
          { token_id: 'down-token', price: '0.03' },
        ]),
      ),
    )

    const result = await EventRepository.getEventBySlug(slug, '', 'de', 'page')
    expect(result.error).toBeNull()
    expect(mocks.findFirst.mock.calls[0]?.[0].with.markets.columns).toEqual({
      metadata: false,
      icon_repair_at: false,
      icon_repair_attempts: false,
    })
    expect(mocks.findFirst.mock.calls[0]?.[0].with.markets.extras.metadata).toBeFunction()
    const projection = new PgDialect().sqlToQuery(
      mocks.findFirst.mock.calls[0]?.[0].with.markets.extras.metadata(markets),
    )
    expect(projection.sql).toContain('jsonb_typeof(to_jsonb("markets"."metadata"))')
    expect(projection.sql).toContain('ELSE to_jsonb("markets"."metadata") END')
    expect(mocks.findFirst.mock.calls[0]?.[0].with.eventTags.with.tag.with.translations.columns).toEqual({ name: true })
    expect(projection.sql).toContain("#> '{event,acceptingOrders}'")
    expect(projection.sql).toContain("#> '{sports,market,acceptingOrders}'")
    expect(projection.sql).toContain("#> '{sports,event,archived}'")
    expect(projection.sql).toContain("ARRAY['outcomes','event','sports']")

    expect(mocks.select).toHaveBeenCalledTimes(2)
    expect(mocks.select.mock.calls[0]?.[0]).toHaveProperty('additional_context_source_hash')
    expect(mocks.select.mock.calls[0]?.[0]).toHaveProperty('rules_source_hash')
    expect(mocks.select.mock.calls[1]?.[0]).toHaveProperty('provider')
    expect(result.data).toMatchObject({
      title: 'Bitcoin hoch oder runter',
      additional_context: 'Übersetzter Kontext',
      rules: 'Übersetzte Regeln',
      has_live_chart: true,
      tags: [{ id: 7, name: 'Krypto', slug: 'crypto' }],
    })
    expect(mocks.outcomePrices).toHaveBeenCalledWith([])
    expect(result.data?.markets[0]).toMatchObject({
      price: 1,
      accepting_orders: false,
      outcomes: [
        { payout_value: 1, buy_price: undefined, last_trade_price: undefined },
        { payout_value: 0, buy_price: undefined, last_trade_price: undefined },
      ],
    })

    mocks.select.mockReset().mockReturnValue(queryResult(Promise.resolve([{ series_slug: 'btc-5m' }])))
    await EventRepository.getEventBySlug(slug, '', 'en')
    expect(mocks.findFirst.mock.calls[1]?.[0].with.markets).not.toHaveProperty('extras')
    expect(mocks.findFirst.mock.calls[1]?.[0].with.markets.columns).toEqual({
      icon_repair_at: false,
      icon_repair_attempts: false,
    })
  })

  it('falls back to the original query on PostgreSQL versions without the projection functions', async () => {
    const source = {
      id: 'btc',
      slug: 'bitcoin-round',
      title: 'Bitcoin up or down',
      created_at: createdAt,
      updated_at: createdAt,
      series_slug: null,
      eventTags: [],
      markets: [],
    }
    const firstFailure = Promise.withResolvers<never>()
    const secondFailure = Promise.withResolvers<never>()
    mocks.findFirst
      .mockReturnValueOnce(firstFailure.promise)
      .mockReturnValueOnce(secondFailure.promise)
      .mockResolvedValue(source)
    const first = EventRepository.getEventBySlug(source.slug, '', 'en', 'page')
    const second = EventRepository.getEventBySlug(source.slug, '', 'en', 'page')
    firstFailure.reject(new Error('Unsupported SQL syntax', { cause: { errno: '42601' } }))
    expect((await first).error).toBeNull()
    secondFailure.reject(new Error('Unsupported SQL syntax', { cause: { errno: '42601' } }))
    expect((await second).error).toBeNull()
    expect(mocks.findFirst).toHaveBeenCalledTimes(4)
    expect(mocks.findFirst.mock.calls[0]?.[0].with.markets).toHaveProperty('extras')
    expect(mocks.findFirst.mock.calls[1]?.[0].with.markets).toHaveProperty('extras')
    expect(mocks.findFirst.mock.calls[2]?.[0].with.markets).not.toHaveProperty('extras')
    expect(mocks.findFirst.mock.calls[3]?.[0].with.markets).not.toHaveProperty('extras')
    expect((await EventRepository.getEventBySlug(source.slug, '', 'en', 'page')).error).toBeNull()
    expect(mocks.findFirst).toHaveBeenCalledTimes(5)
    expect(mocks.findFirst.mock.calls[4]?.[0].with.markets).not.toHaveProperty('extras')
  })

  it('preserves event data when the targeted chart query fails, logs only one sanitized error and recovers', async () => {
    const source = {
      id: 'btc',
      slug: 'bitcoin-round',
      title: 'Bitcoin up or down',
      status: 'resolved',
      created_at: createdAt,
      updated_at: createdAt,
      series_slug: 'btc-15m',
      eventTags: [],
      markets: [
        { condition_id: 'condition-1', title: 'Up or down', slug: 'bitcoin-round', condition: { outcomes: [] } },
      ],
    }
    mocks.findFirst.mockResolvedValue(source)
    const error = new Error('SQL params and sensitive data', { cause: { errno: '57014' } })
    const onError = mock()
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.select
        .mockImplementationOnce(() => {
          throw error
        })
        .mockImplementationOnce(() => {
          throw error
        })
      const degraded = await EventRepository.getEventBySlug(source.slug, '', 'en', 'page', onError)
      expect(degraded.error).toBeNull()
      expect(degraded.data).toMatchObject({ slug: source.slug, has_live_chart: false })
      expect(onError).toHaveBeenCalledTimes(1)
      expect(mocks.select).toHaveBeenCalledTimes(2)
      expect(warn.mock.calls).toEqual([
        ['Event live chart query failed:', { seriesSlug: 'btc-15m', code: undefined, sqlState: '57014' }],
      ])
      mocks.select.mockReturnValueOnce(queryResult(Promise.resolve([{ series_slug: 'btc-15m', enabled: true }])))
      expect((await EventRepository.getEventBySlug(source.slug, '', 'en', 'page', onError)).data?.has_live_chart).toBe(
        true,
      )
      expect(onError).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('recovers a transient cached chart lookup through the targeted fallback without degrading the event', async () => {
    const source = {
      id: 'btc',
      slug: 'bitcoin-round',
      title: 'Bitcoin up or down',
      status: 'resolved',
      created_at: createdAt,
      updated_at: createdAt,
      series_slug: 'btc-15m',
      eventTags: [],
      markets: [
        { condition_id: 'condition-1', title: 'Up or down', slug: 'bitcoin-round', condition: { outcomes: [] } },
      ],
    }
    mocks.findFirst.mockResolvedValue(source)
    mocks.select
      .mockImplementationOnce(() => {
        throw new Error('Chart query temporarily unavailable')
      })
      .mockReturnValueOnce(queryResult(Promise.resolve([{ series_slug: 'btc-15m' }])))
    const onError = mock()
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const recovered = await EventRepository.getEventBySlug(source.slug, '', 'en', 'page', onError)
      expect(recovered.error).toBeNull()
      expect(recovered.data?.has_live_chart).toBe(true)
      expect(mocks.select).toHaveBeenCalledTimes(2)
      expect(mocks.select.mock.calls[1]?.[0]).toEqual({ series_slug: event_live_chart_configs.series_slug })
      expect(onError).not.toHaveBeenCalled()
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it.each(['soon', 'liveAndSoon'] as const)('binds ISO timestamps in the %s sports feed SQL', async (mode) => {
    const conditions: SQL[] = []
    const order: SQL[] = []
    const feedQuery = {
      from() {
        return this
      },
      innerJoin() {
        return this
      },
      where(condition: SQL) {
        conditions.push(condition)
        return this
      },
      orderBy(...clauses: SQL[]) {
        order.push(...clauses)
        return this
      },
      limit() {
        return Promise.resolve([])
      },
    }
    mocks.select.mockImplementation((columns?: Record<string, unknown>) =>
      columns?.id ? feedQuery : new QueryBuilder().select(),
    )

    expect(await EventRepository.listSportsFeedEvents({ mode, sportsVertical: 'esports' })).toEqual({
      data: [],
      error: null,
    })
    const queries = [...conditions, ...order].map((clause) => new PgDialect().sqlToQuery(clause))
    const timestampParams = queries
      .flatMap((query) => query.params)
      .filter((value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value))
    expect(timestampParams).toHaveLength(mode === 'soon' ? 1 : 5)
    expect(new Set(timestampParams).size).toBe(1)
    expect(queries.flatMap((query) => query.params).some((value) => value instanceof Date)).toBe(false)
    expect(queries.map((query) => query.sql).join(' ')).toContain('::timestamptz')
    expect(mocks.select.mock.calls.filter(([columns]) => columns?.id)).toHaveLength(1)
  })

  it('preserves candidate cards when optional live-chart config fails', async () => {
    mocks.select.mockImplementation((columns?: Record<string, unknown>) => {
      if (columns?.series_slug) {
        throw new Error('chart configuration temporarily unavailable')
      }
      return queryResult(Promise.resolve(columns?.id ? [{ id: 'candidate' }] : []))
    })
    mocks.findMany.mockResolvedValue([
      {
        id: 'candidate',
        slug: 'round',
        status: 'active',
        series_slug: 'btc-15m',
        created_at: createdAt,
        updated_at: createdAt,
        eventTags: [],
        markets: [{ is_resolved: false, condition: { resolved: false } }],
      },
    ])
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const result = await EventRepository.listEventCandidates({ tag: 'crypto', locale: 'en' })
      expect(result.error).toBeNull()
      expect(result.data).toHaveLength(1)
      expect(result.data?.[0]).toMatchObject({ slug: 'round', has_live_chart: false })
    } finally {
      warn.mockRestore()
    }
  })

  it('distinguishes an absent event from a transient database error', async () => {
    mocks.findFirst.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Database unavailable'))
    expect(await EventRepository.getEventBySlug('missing')).toEqual({ data: null, error: 'Event not found' })
    const failed = await EventRepository.getEventBySlug('missing')
    expect(failed.data).toBeNull()
    expect(failed.error).not.toBe('Event not found')
  })

  it('filters event market metadata at the relation and distinguishes missing event from DB failure', async () => {
    mocks.findFirst.mockResolvedValueOnce({
      enable_neg_risk: true,
      markets: [
        { condition_id: '0xabc', title: 'Winner', slug: 'winner', neg_risk: true, condition: { outcomes: [] } },
      ],
    })
    expect((await EventRepository.getEventMarketMetadata('event', ' 0xABC ')).data).toMatchObject([
      { condition_id: '0xabc', event_enable_neg_risk: true, neg_risk: true },
    ])
    const where = mocks.findFirst.mock.calls[0]?.[0].with.markets.where.RAW(markets)
    const conditionQuery = new PgDialect().sqlToQuery(where)
    expect(conditionQuery.params).toEqual(['0xABC', '0xabc'])
    expect(conditionQuery.sql).toContain('LOWER("markets"."condition_id")')
    mocks.findFirst.mockResolvedValueOnce({ enable_neg_risk: false, markets: [] })
    expect(await EventRepository.getEventMarketMetadata('event', [])).toEqual({ data: [], error: null })
    expect(
      new PgDialect().sqlToQuery(mocks.findFirst.mock.calls[1]?.[0].with.markets.where.RAW(markets)).sql,
    ).toContain('1 = 0')
    mocks.findFirst.mockResolvedValueOnce(undefined)
    expect(await EventRepository.getEventMarketMetadata('missing', '0xabc')).toEqual({
      data: null,
      error: 'Event not found',
    })
    mocks.findFirst.mockRejectedValueOnce(new Error('Database unavailable'))
    expect((await EventRepository.getEventMarketMetadata('event', '0xabc')).error).not.toBe('Event not found')
    expect(mocks.cacheLife).not.toHaveBeenCalled()
  })

  it('does not read global chart configuration for events without a single configured series', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'btc',
      slug: 'bitcoin-round',
      title: 'Bitcoin up or down',
      created_at: createdAt,
      updated_at: createdAt,
      series_slug: null,
      eventTags: [],
      markets: [],
    })
    const result = await EventRepository.getEventBySlug('bitcoin-round', '', 'en', 'page')
    expect(result.error).toBeNull()
    expect(result.data?.has_live_chart).toBe(false)
    expect(mocks.select).not.toHaveBeenCalled()
  })

  it.each([
    [false, PUBLIC_EVENT_PAGE_CACHE_LIFE],
    [true, RESOLVED_EVENT_PAGE_CACHE_LIFE],
  ] as const)('keeps chart configuration independent of series navigation (final=%s)', async (isFinal, cacheLife) => {
    const config = { series_slug: 'btc-5m', provider: 'chainlink', window_seconds: 60, enabled: true }
    mocks.select.mockReturnValue(queryResult(Promise.resolve([config])))

    expect(await EventRepository.getLiveChartConfigBySeriesSlug('btc-5m', isFinal)).toEqual({
      data: config,
      error: null,
    })
    expect(mocks.select).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: event_live_chart_configs.provider,
        window_seconds: event_live_chart_configs.window_seconds,
      }),
    )
    expect(mocks.select.mock.calls[0]?.[0]).not.toHaveProperty('event_type')
    expect(mocks.cacheLife).toHaveBeenCalledWith(cacheLife)
    expect(mocks.cacheTag).not.toHaveBeenCalled()
  })

  it('returns a transient series database error through QueryResult and retries the next read', async () => {
    mocks.select
      .mockImplementationOnce(() => {
        throw new Error('Database temporarily unavailable')
      })
      .mockReturnValueOnce(queryResult(Promise.resolve([])))

    const failed = await EventRepository.getSeriesEventsBySeriesSlug('btc-5m')
    expect(failed.data).toBeNull()
    expect(failed.error).toBeString()
    expect(await EventRepository.getSeriesEventsBySeriesSlug('btc-5m')).toEqual({ data: [], error: null })
    expect(mocks.select).toHaveBeenCalledTimes(2)
  })

  it('returns a transient chart database error through QueryResult and recovers without caching a missing config', async () => {
    const config = { series_slug: 'btc-5m', enabled: true }
    mocks.select
      .mockImplementationOnce(() => {
        throw new Error('Database temporarily unavailable')
      })
      .mockReturnValueOnce(queryResult(Promise.resolve([config])))

    const failed = await EventRepository.getLiveChartConfigBySeriesSlug('btc-5m')
    expect(failed.data).toBeNull()
    expect(failed.error).toBeString()
    expect(await EventRepository.getLiveChartConfigBySeriesSlug('btc-5m')).toEqual({ data: config, error: null })
    expect(mocks.select).toHaveBeenCalledTimes(2)
  })
})
