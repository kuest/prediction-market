import type { SQL } from 'drizzle-orm'

import { afterEach, beforeEach, describe, expect, it, jest, mock } from 'bun:test'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

import {
  hoisted,
  spyOn,
  stubEnv,
  stubGlobal,
  unstubAllEnvs,
  unstubAllGlobals,
  useFakeTimers,
  useRealTimers,
} from '../bun-test-helpers'

const mocks = hoisted(() => ({
  fetch: mock(),
  isCronAuthorized: mock(),
  loadAllowedMarketCreatorWallets: mock(),
  loadAutoDeployNewEventsEnabled: mock(),
  refreshAllowedMarketCreatorSiteSources: mock(),
  select: mock(),
  update: mock(),
  insert: mock(),
  transaction: mock(),
  revalidateTag: mock(),
  syncPayouts: mock(),
}))

void mock.module('@/lib/auth-cron', () => ({
  isCronAuthorized: (...args: any[]) => mocks.isCronAuthorized(...args),
}))

void mock.module('@/lib/allowed-market-creators-server', () => ({
  loadAllowedMarketCreatorWallets: (...args: any[]) => mocks.loadAllowedMarketCreatorWallets(...args),
  refreshAllowedMarketCreatorSiteSources: (...args: any[]) => mocks.refreshAllowedMarketCreatorSiteSources(...args),
}))

void mock.module('@/lib/db/utils/run-query', () => ({
  runQuery: async (callback: () => Promise<unknown>) => await callback(),
}))

void mock.module('@/lib/drizzle', () => ({
  db: {
    select: (...args: any[]) => mocks.select(...args),
    update: (...args: any[]) => mocks.update(...args),
    insert: (...args: any[]) => mocks.insert(...args),
    transaction: (...args: any[]) => mocks.transaction(...args),
  },
}))

void mock.module('@/lib/event-sync-settings', () => ({
  loadAutoDeployNewEventsEnabled: (...args: any[]) => mocks.loadAutoDeployNewEventsEnabled(...args),
}))

const nextCache = await import('next/cache')
void mock.module('next/cache', () => ({
  ...nextCache,
  revalidateTag: (...args: any[]) => mocks.revalidateTag(...args),
}))

void mock.module('@/lib/resolution-payout-sync', () => ({
  syncMissingOnChainResolvedPayouts: (...args: any[]) => mocks.syncPayouts(...args),
}))

function makeSelectChain(result: unknown[]) {
  return {
    from: () => ({
      where: () => ({
        limit: async () => result,
      }),
    }),
  }
}

function makeUpdateChain(result: Array<{ id: string }>, onSet?: (payload: unknown) => void) {
  return {
    set: (payload: unknown) => {
      onSet?.(payload)
      return {
        where: () => ({
          returning: async () => result,
        }),
      }
    },
  }
}

describe('sync events route', () => {
  beforeEach(() => {
    stubGlobal('fetch', mocks.fetch)

    mocks.fetch.mockReset()
    mocks.isCronAuthorized.mockReset()
    mocks.loadAllowedMarketCreatorWallets.mockReset()
    mocks.loadAutoDeployNewEventsEnabled.mockReset()
    mocks.refreshAllowedMarketCreatorSiteSources.mockReset()
    mocks.select.mockReset()
    mocks.update.mockReset()
    mocks.insert.mockReset()
    mocks.transaction.mockReset()
    mocks.revalidateTag.mockReset()
    mocks.syncPayouts.mockReset()
  })

  afterEach(() => {
    useRealTimers()
    unstubAllEnvs()
    unstubAllGlobals()
    jest.restoreAllMocks()
  })

  it('keeps an incoming additional context timestamp when only the timestamp field is present', async () => {
    const { resolveAdditionalContextUpdatedAtIso } = await import('@/app/api/sync/events/route')

    expect(
      resolveAdditionalContextUpdatedAtIso({
        hasAdditionalContextField: false,
        hasAdditionalContextTimeField: true,
        additionalContext: null,
        additionalContextUpdatedAtIso: '2026-08-25T12:00:00.000Z',
        existingAdditionalContextUpdatedAtIso: '2026-08-24T12:00:00.000Z',
      }),
    ).toBe('2026-08-25T12:00:00.000Z')
  })

  it('invalidates both normalized series tags when an event moves between series', async () => {
    const { getSeriesSlugsForCacheInvalidation, normalizeSeriesSlugsForCacheInvalidation } =
      await import('@/app/api/sync/events/route')

    expect(getSeriesSlugsForCacheInvalidation(' old-series ', 'new-series')).toEqual(['old-series', 'new-series'])
    expect(getSeriesSlugsForCacheInvalidation(' old-series ', 'old-series')).toEqual(['old-series'])
    expect(getSeriesSlugsForCacheInvalidation('old-series', null)).toEqual(['old-series'])
    expect(
      normalizeSeriesSlugsForCacheInvalidation([' old-series ', 'new-series', 'old-series', 'new-series ']),
    ).toEqual(['old-series', 'new-series'])
  })

  it('normalizes mirror token IDs and detects an explicit mapping removal', async () => {
    const {
      hasPolymarketOutcomeTokenMappingChanged,
      normalizePolymarketOutcomeTokenIds,
      resolvePolymarketOutcomeAssetIds,
    } = await import('@/app/api/sync/events/route')
    const existing = [
      { outcomeIndex: 0, polymarketTokenId: '100' },
      { outcomeIndex: 1, polymarketTokenId: '200' },
    ]

    expect(normalizePolymarketOutcomeTokenIds(undefined)).toEqual([])
    expect(hasPolymarketOutcomeTokenMappingChanged(normalizePolymarketOutcomeTokenIds([null, null]), existing)).toBe(
      true,
    )
    expect(hasPolymarketOutcomeTokenMappingChanged(normalizePolymarketOutcomeTokenIds(['100', '200']), existing)).toBe(
      false,
    )

    expect(
      resolvePolymarketOutcomeAssetIds({
        mirror_protocol: 'polyv2',
        mirror_outcome_token_ids: ['legacy-yes', 'legacy-no'],
        mirror_position_ids: ['12345678901234567890', '98765432109876543210'],
        outcomes: [{ mirror_position_id: '12345678901234567890' }, { mirror_position_id: '98765432109876543210' }],
      }),
    ).toEqual({ hasMapping: true, ids: ['12345678901234567890', '98765432109876543210'] })
    expect(
      resolvePolymarketOutcomeAssetIds({
        mirror_protocol: 'polyv2',
        mirror_outcome_token_ids: ['legacy-yes', 'legacy-no'],
        mirror_position_ids: ['12345678901234567890', '98765432109876543210'],
        outcomes: [{ mirror_position_id: '12345678901234567890' }, { mirror_position_id: 'stale-id' }],
      }),
    ).toEqual({ hasMapping: true, ids: [null, null] })
    expect(
      resolvePolymarketOutcomeAssetIds({
        mirror_protocol: 'polyv2',
        mirror_position_ids: ['12345678901234567890', '12345678901234567890'],
        outcomes: [{ mirror_position_id: '12345678901234567890' }, { mirror_position_id: '12345678901234567890' }],
      }),
    ).toEqual({ hasMapping: true, ids: [null, null] })
    expect(resolvePolymarketOutcomeAssetIds({ mirror_outcome_token_ids: ['100', '200'] })).toEqual({
      hasMapping: true,
      ids: ['100', '200'],
    })
  })

  it('queues changed market icon references even when an old icon remains, without resetting unchanged backoff', async () => {
    const { resolveMarketIconRepairSchedule } = await import('@/app/api/sync/events/route')
    const existingReference = 'A'.repeat(43)
    const changedReference = 'B'.repeat(43)
    const existingMarket = { icon_url: 'old.png', metadata: JSON.stringify({ icon: existingReference }) }
    const now = Date.parse('2026-12-29T00:00:00Z')
    const scheduled = { icon_repair_at: new Date(now), icon_repair_attempts: 0 }
    expect(resolveMarketIconRepairSchedule(existingMarket, changedReference, null, now)).toEqual(scheduled)
    expect(resolveMarketIconRepairSchedule(existingMarket, existingReference, null, now)).toEqual({})
    expect(resolveMarketIconRepairSchedule(undefined, changedReference, null, now)).toEqual(scheduled)
    expect(resolveMarketIconRepairSchedule(undefined, changedReference, 'new.png', now)).toEqual({
      icon_repair_at: null,
      icon_repair_attempts: 0,
    })
  })

  it('uses one canonical storage path for the same immutable asset reference', async () => {
    const { buildCanonicalIconStoragePath } = await import('@/app/api/sync/events/route')

    const id = 'A'.repeat(43)
    const storagePath = 'events/icons/event'
    expect(buildCanonicalIconStoragePath(id, storagePath)).toBe(`icons/source/${id}.png`)
    expect(buildCanonicalIconStoragePath(`https://assets.kuest.com/${id}`, storagePath)).toBe(`icons/source/${id}.png`)
    expect(buildCanonicalIconStoragePath(`https://assets.kuest.com/${id}?signature=one`, storagePath)).toBe(storagePath)
    expect(buildCanonicalIconStoragePath(`https://assets.kuest.com/${id}#fragment`, storagePath)).toBe(storagePath)
    expect(buildCanonicalIconStoragePath(`irys://${id}`, storagePath)).toBe(storagePath)
    expect(buildCanonicalIconStoragePath(`https://gateway.irys.xyz/${id}`, storagePath)).toBe(storagePath)
    expect(buildCanonicalIconStoragePath('https://example.com/icon.png', storagePath)).toBe(storagePath)
    stubEnv('ASSETS_URL', 'https://assets.operator.example')
    expect(buildCanonicalIconStoragePath(`https://assets.kuest.com/${id}`, storagePath)).toBe(`icons/source/${id}.png`)
    expect(buildCanonicalIconStoragePath(`https://assets.operator.example/${id}`, storagePath)).toBe(
      `icons/source/${id}.png`,
    )
    expect(buildCanonicalIconStoragePath(`https://assets.operator.example/${id}?signature=two`, storagePath)).toBe(
      storagePath,
    )
    expect(buildCanonicalIconStoragePath(`https://assets.kuest.com/${id}?signature=three`, storagePath)).toBe(
      storagePath,
    )
  })

  it('isolates fallback icon paths by event owner, exact slug and condition identity', async () => {
    const { buildEventIconStoragePath, buildMarketIconStoragePath } = await import('@/app/api/sync/events/route')
    const reference = 'https://example.com/icon.png'
    const creator = '0xabcdef0000000000000000000000000000000001'
    const anotherCreator = '0xabcdef0000000000000000000000000000000002'
    const path = buildEventIconStoragePath(reference, creator, 'Event title')
    expect(path).toStartWith('events/icons/')
    expect(path).toBe(buildEventIconStoragePath(reference, creator.toUpperCase(), 'Event title'))
    expect(path).not.toBe(buildEventIconStoragePath(reference, creator, 'event-title'))
    expect(path).not.toBe(buildEventIconStoragePath(reference, anotherCreator, 'Event title'))
    expect(buildMarketIconStoragePath(reference, 'condition-a')).not.toBe(
      buildMarketIconStoragePath(reference, 'condition-b'),
    )
    const assetId = 'A'.repeat(43)
    expect(buildEventIconStoragePath(assetId, creator, 'Event title')).toBe(`icons/source/${assetId}.png`)
    expect(buildMarketIconStoragePath(assetId, 'condition-a')).toBe(`icons/source/${assetId}.png`)
  })

  it('uses collision-resistant sports logo keys while retaining immutable asset keys', async () => {
    const { buildSportsLogoStoragePath } = await import('@/app/api/sync/events/route')
    const first = 'https://example.com/logo?token=one'
    const second = 'https://example.com/logo?token=two'
    const path = buildSportsLogoStoragePath(first)
    expect(path).toMatch(/^sports\/team-logos\/logo-[a-f0-9]{64}$/)
    expect(path).toBe(buildSportsLogoStoragePath(first))
    expect(path).not.toBe(buildSportsLogoStoragePath(second))
    const assetId = 'A'.repeat(43)
    expect(buildSportsLogoStoragePath(assetId)).toBe(`icons/source/${assetId}.png`)
    expect(buildSportsLogoStoragePath(`https://assets.kuest.com/${assetId}?signed=value`)).toMatch(
      /^sports\/team-logos\/logo-[a-f0-9]{64}$/,
    )
  })

  it('reuses sports source payload when partial incoming identity resolves to the same source', async () => {
    const { mergeSportsSourceFieldsWithExisting } = await import('@/app/api/sync/events/route')

    expect(
      mergeSportsSourceFieldsWithExisting({
        current: {
          provider: 'thesportsdb',
          eventId: null,
          gameId: null,
          leagueId: null,
          leagueLabel: null,
          matchConfidence: null,
          payload: null,
        },
        existing: {
          sports_source_provider: 'thesportsdb',
          sports_source_event_id: '123',
          sports_source_game_id: null,
          sports_source_league_id: '4328',
          sports_source_league_label: 'Premier League',
          sports_source_match_confidence: '0.8700',
          sports_source_payload: { provider: 'thesportsdb', eventId: '123' },
        },
      }),
    ).toEqual({
      provider: 'thesportsdb',
      eventId: '123',
      gameId: null,
      leagueId: '4328',
      leagueLabel: 'Premier League',
      matchConfidence: '0.8700',
      payload: { provider: 'thesportsdb', eventId: '123' },
    })
  })

  it('clears stale sports source details when incoming identity changes', async () => {
    const { mergeSportsSourceFieldsWithExisting } = await import('@/app/api/sync/events/route')

    expect(
      mergeSportsSourceFieldsWithExisting({
        current: {
          provider: 'thesportsdb',
          eventId: '456',
          gameId: null,
          leagueId: null,
          leagueLabel: null,
          matchConfidence: null,
          payload: null,
        },
        existing: {
          sports_source_provider: 'thesportsdb',
          sports_source_event_id: '123',
          sports_source_game_id: null,
          sports_source_league_id: '4328',
          sports_source_league_label: 'Premier League',
          sports_source_match_confidence: '0.8700',
          sports_source_payload: { provider: 'thesportsdb', eventId: '123' },
        },
      }),
    ).toEqual({
      provider: 'thesportsdb',
      eventId: '456',
      gameId: null,
      leagueId: null,
      leagueLabel: null,
      matchConfidence: null,
      payload: null,
    })
  })

  it('does not merge old sports source ids into a provider switch', async () => {
    const { mergeSportsSourceFieldsWithExisting } = await import('@/app/api/sync/events/route')

    expect(
      mergeSportsSourceFieldsWithExisting({
        current: {
          provider: 'pandascore',
          eventId: null,
          gameId: null,
          leagueId: null,
          leagueLabel: null,
          matchConfidence: null,
          payload: null,
        },
        existing: {
          sports_source_provider: 'thesportsdb',
          sports_source_event_id: '123',
          sports_source_game_id: '999',
          sports_source_league_id: '4328',
          sports_source_league_label: 'Premier League',
          sports_source_match_confidence: '0.8700',
          sports_source_payload: { provider: 'thesportsdb', eventId: '123' },
        },
      }),
    ).toEqual({
      provider: 'pandascore',
      eventId: null,
      gameId: null,
      leagueId: null,
      leagueLabel: null,
      matchConfidence: null,
      payload: null,
    })
  })

  it('does not reuse legacy sports source providers or ids', async () => {
    const { mergeSportsSourceFieldsWithExisting } = await import('@/app/api/sync/events/route')

    expect(
      mergeSportsSourceFieldsWithExisting({
        current: {
          provider: null,
          eventId: null,
          gameId: null,
          leagueId: null,
          leagueLabel: null,
          matchConfidence: null,
          payload: null,
        },
        existing: {
          sports_source_provider: 'legacy',
          sports_source_event_id: '123',
          sports_source_game_id: '999',
          sports_source_league_id: 'old-league',
          sports_source_league_label: 'Old League',
          sports_source_match_confidence: '0.5000',
          sports_source_payload: { provider: 'legacy', eventId: '123' },
        },
      }),
    ).toEqual({
      provider: null,
      eventId: null,
      gameId: null,
      leagueId: null,
      leagueLabel: null,
      matchConfidence: null,
      payload: null,
    })
  })

  it('includes null event sports source fields when any source field is updated', async () => {
    const { buildEventSportsSourceUpsertPayload } = await import('@/app/api/sync/events/route')
    const selectedAt = new Date('2026-07-06T12:00:00.000Z')

    expect(
      buildEventSportsSourceUpsertPayload({
        sports_source_provider: 'thesportsdb',
        sports_source_event_id: '456',
        sports_source_game_id: null,
        sports_source_league_id: null,
        sports_source_league_label: null,
        sports_source_match_confidence: null,
        sports_source_payload: null,
        sports_source_selected_at: selectedAt,
      }),
    ).toEqual({
      sports_source_provider: 'thesportsdb',
      sports_source_event_id: '456',
      sports_source_game_id: null,
      sports_source_league_id: null,
      sports_source_league_label: null,
      sports_source_match_confidence: null,
      sports_source_payload: null,
      sports_source_selected_at: selectedAt,
    })
  })

  it('includes null market sports source fields when any source field is updated', async () => {
    const { buildMarketSportsSourceUpsertPayload } = await import('@/app/api/sync/events/route')

    expect(
      buildMarketSportsSourceUpsertPayload({
        sports_source_provider: 'pandascore',
        sports_source_event_id: null,
        sports_source_game_id: null,
        sports_source_league_id: null,
        sports_source_league_label: null,
        sports_source_market_id: null,
        sports_source_match_confidence: null,
        sports_source_payload: null,
      }),
    ).toEqual({
      sports_source_provider: 'pandascore',
      sports_source_event_id: null,
      sports_source_game_id: null,
      sports_source_league_id: null,
      sports_source_league_label: null,
      sports_source_market_id: null,
      sports_source_match_confidence: null,
      sports_source_payload: null,
    })
  })

  it('treats market metadata as expired only after the one-day grace period', async () => {
    const { isMarketMetadataExpired } = await import('@/app/api/sync/events/route')
    const now = Date.parse('2026-08-03T12:00:00.000Z')

    expect(
      isMarketMetadataExpired(
        {
          end_time: '2026-08-02T11:59:59.999Z',
          event: { end_time: '2026-08-10T00:00:00.000Z' },
        },
        now,
      ),
    ).toBe(true)
    expect(isMarketMetadataExpired({ event: { end_time: '2026-08-02T12:00:00.000Z' } }, now)).toBe(false)
    expect(isMarketMetadataExpired({ event: {} }, now)).toBe(false)
  })

  it.each([
    'timestamp',
    'metadata-retry',
    'condition',
    'outcome',
    'payout',
    'partial-failure',
    'moved-failure',
    'hidden-failure',
    'series-failure',
    'previous-good',
    'previous-page',
    'malformed',
    'creator-mismatch',
    'creator-unknown',
    'creator-recovered',
    'creator-case',
    'creator-race',
  ])('invalidates a resolved event for changed data or a partial failure (%s)', async (change) => {
    const rejectedOwner = change === 'creator-mismatch' || change === 'creator-unknown'
    const ownerRace = change === 'creator-race'
    const createdAt = '1785758300'
    const updatedAt = '1785758400'
    const creator = '0xabcdef0000000000000000000000000000000001'
    const metadataHash = 'A'.repeat(43)
    const moved = change === 'moved-failure' || change === 'hidden-failure'
    const priorGood = change === 'previous-good' || change === 'previous-page'
    const seriesFailure = change === 'series-failure'
    const failed = moved || priorGood || change === 'partial-failure' || seriesFailure || ownerRace
    const metadata = {
      ...(change === 'hidden-failure' ? { archived: true } : {}),
      name: 'Bitcoin up or down',
      slug: 'btc-15m',
      outcomes: [{ outcome: 'Up' }, { outcome: 'Down' }],
      event: {
        title: change === 'malformed' ? '' : 'Bitcoin up or down',
        slug: 'btc-15m',
        ...(seriesFailure ? { series_slug: 'new-series', league: 'NBA' } : {}),
        ...(rejectedOwner ? { icon: 'https://example.com/event.png' } : {}),
      },
      ...(rejectedOwner
        ? {
            icon: 'https://example.com/market.png',
            sports: { event: { teams: [{ logo: 'https://example.com/team.png' }] } },
          }
        : {}),
    }
    const oldTimestamp = new Date(Number(createdAt) * 1000)
    const storedTimestamp = change === 'metadata-retry' ? new Date(Number(updatedAt) * 1000) : oldTimestamp
    const storedMetadata = change === 'metadata-retry' ? { ...metadata, name: 'Old title' } : metadata
    const upserts: Array<{ table: string; setWhere: SQL }> = []
    const changedTables: Record<string, string> = {
      'metadata-retry': 'markets',
      condition: 'conditions',
      outcome: 'outcomes',
      'partial-failure': 'markets',
      'moved-failure': 'markets',
      'hidden-failure': 'markets',
      'previous-good': 'markets',
      'previous-page': 'markets',
    }
    const updates: unknown[] = []
    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.loadAllowedMarketCreatorWallets.mockResolvedValue({ data: [creator], error: null })
    mocks.loadAutoDeployNewEventsEnabled.mockResolvedValue(false)
    mocks.refreshAllowedMarketCreatorSiteSources.mockResolvedValue({ errors: [] })
    const condition = {
      id: 'condition',
      oracle: 'oracle',
      questionId: 'question',
      resolved: true,
      metadataHash,
      creator,
      creationTimestamp: createdAt,
      updatedAt,
    }
    const goodCondition = { ...condition, id: 'good-condition', updatedAt: createdAt }
    const goodMetadata = { ...metadata, event: { ...metadata.event, slug: 'good-event' } }
    function page(conditions: unknown[]) {
      return { ok: true, json: async () => ({ data: { conditions } }) }
    }
    let syncingGood = false
    const operations: string[] = []
    mocks.revalidateTag.mockImplementation((tag) => operations.push(String(tag)))
    mocks.syncPayouts.mockImplementation(async (id) => {
      if (failed && id === 'condition') {
        throw new Error('Failed to read payout')
      }
      return change === 'payout'
    })
    if (priorGood) {
      const priorConditions =
        change === 'previous-page'
          ? [
              ...Array.from({ length: 199 }, (_, index) => ({
                ...goodCondition,
                id: `skip-${index}`,
                creator: '0xnot-allowed',
              })),
              goodCondition,
            ]
          : [goodCondition, condition]
      mocks.fetch.mockResolvedValueOnce(page(priorConditions)).mockImplementationOnce(async () => {
        syncingGood = true
        return Response.json(goodMetadata)
      })
      if (change === 'previous-page') {
        mocks.fetch.mockResolvedValueOnce(page([condition]))
      }
    } else {
      mocks.fetch.mockResolvedValueOnce(page([condition]))
    }
    mocks.fetch.mockImplementationOnce(async () => {
      syncingGood = false
      return Response.json(metadata)
    })

    mocks.select.mockImplementation((fields: Record<string, unknown>) => {
      const eventId = syncingGood ? 'good-event-id' : 'event-id'
      const allEvents = [
        { id: 'event-id', slug: 'btc-15m' },
        { id: 'old-event-id', slug: 'old-event' },
        { id: 'good-event-id', slug: 'good-event' },
      ]
      const dialect = new PgDialect()
      let rows: unknown[] = []
      if ('oracle' in fields) {
        rows = [
          {
            oracle: 'oracle',
            question_id: 'question',
            resolved: true,
            metadata_hash: metadataHash,
            creator,
            updated_at: storedTimestamp,
          },
        ]
      } else if ('start_date' in fields) {
        rows = ownerRace
          ? []
          : [
              {
                id: eventId,
                title: rejectedOwner ? 'Original event title' : metadata.event.title,
                creator:
                  change === 'creator-mismatch'
                    ? '0x2222222222222222222222222222222222222222'
                    : change === 'creator-unknown' || change === 'creator-recovered'
                      ? null
                      : change === 'creator-case'
                        ? creator.toUpperCase()
                        : creator,
                series_slug: seriesFailure ? 'old-series' : null,
                created_at: oldTimestamp,
                enable_neg_risk: false,
                neg_risk_augmented: false,
                neg_risk: false,
              },
            ]
      } else if ('polymarket_condition_id' in fields) {
        rows =
          rejectedOwner || ownerRace
            ? []
            : [
                {
                  condition_id: syncingGood ? 'good-condition' : 'condition',
                  event_id: moved ? 'old-event-id' : eventId,
                  is_resolved: true,
                  metadata: JSON.stringify(storedMetadata),
                  updated_at: storedTimestamp,
                },
              ]
      } else if ('isPolymarketMirror' in fields) {
        rows = [{ isPolymarketMirror: false }]
      } else if ('is_hidden' in fields) {
        rows = [{ is_hidden: true }]
      }
      return {
        from: () => ({
          where: (where: SQL) => {
            const query = dialect.sqlToQuery(where)
            const params = query.params
            if (ownerRace && Object.keys(fields).join() === 'id' && params.includes('btc-15m')) {
              expect(query.sql).toContain('lower("events"."creator")')
              expect(params).toContain(creator)
            }
            const selected = allEvents.filter(({ id }) => params.includes(id))
            if ('resolved_at' in fields) {
              rows = selected.map(({ id }) => ({ id, status: 'resolved', resolved_at: oldTimestamp }))
            } else if ('is_active' in fields) {
              rows = selected
                .filter(({ id }) => id !== 'old-event-id')
                .map(({ id }) => ({ event_id: id, is_active: false, is_resolved: true }))
            } else if ('series_slug' in fields && 'slug' in fields) {
              rows = selected.map(({ slug }) => ({ slug, series_slug: seriesFailure ? 'new-series' : null }))
            }
            return Object.assign(Promise.resolve(rows), {
              limit: async () => rows,
              orderBy: () => ({ limit: async () => rows }),
            })
          },
        }),
      }
    })
    mocks.update.mockImplementation((table) => ({
      set: (payload: Record<string, unknown>) => {
        if (getTableName(table) === 'events' && 'creator' in payload) {
          updates.push(payload)
          return {
            where: (where: SQL) => {
              const query = new PgDialect().sqlToQuery(where)
              expect(query.sql).toContain('EXISTS')
              expect(query.sql).toContain('NOT EXISTS')
              expect(query.sql).toContain('IS DISTINCT FROM')
              expect(query.sql).toContain('lower(c.creator)')
              expect(query.params).toContain(creator)
              return { returning: async () => (change === 'creator-recovered' ? [{ creator }] : []) }
            },
          }
        }
        return makeUpdateChain([{ id: 'sync-row' }], (payload) => {
          updates.push(payload)
          if ('cursor_id' in (payload as Record<string, unknown>)) {
            operations.push(String((payload as Record<string, unknown>).cursor_id))
          }
          if (change === 'hidden-failure' && 'is_hidden' in (payload as Record<string, unknown>)) {
            throw new Error('Failed to synchronize archive visibility')
          }
        }).set(payload)
      },
    }))
    mocks.insert.mockImplementation((table) => {
      if (ownerRace && getTableName(table) === 'events') {
        throw new Error('Duplicate event slug')
      }
      return {
        values: () => ({
          onConflictDoUpdate: ({ setWhere }: { setWhere: SQL }) => {
            const tableName = getTableName(table)
            upserts.push({ table: tableName, setWhere })
            if (seriesFailure && tableName === 'event_sports') {
              throw new Error('Failed to synchronize event sports metadata')
            }
            return { returning: async () => (tableName === changedTables[change] ? [{ id: 'condition' }] : []) }
          },
        }),
      }
    })
    mocks.transaction.mockImplementation(async (callback) =>
      callback({ select: mocks.select, insert: mocks.insert, update: mocks.update }),
    )

    const { GET } = await import('@/app/api/sync/events/route')
    const { cacheTags } = await import('@/lib/cache-tags')
    const response = await GET(
      new Request('https://example.com/api/sync/events', { headers: { authorization: 'Bearer cron-secret' } }),
    )

    expect(response.status).toBe(failed ? 500 : 200)
    const body = await response.json()
    if (failed) {
      expect(body.error).toContain(
        ownerRace
          ? 'Duplicate event slug'
          : seriesFailure
            ? 'Failed to synchronize event sports metadata'
            : change === 'hidden-failure'
              ? 'Failed to atomically synchronize market'
              : 'Failed to read payout',
      )
    } else {
      expect(body).toMatchObject(
        change === 'malformed' || rejectedOwner ? { processed: 0, errors: 1 } : { processed: 1, errors: 0 },
      )
    }
    expect(upserts.map(({ table }) => table)).toEqual(
      change === 'malformed' || rejectedOwner
        ? []
        : [
            ...(priorGood ? ['markets', 'outcomes'] : []),
            ...(change === 'metadata-retry' ? [] : ['conditions']),
            ...(ownerRace ? [] : seriesFailure ? ['event_sports'] : ['markets', 'outcomes']),
          ],
    )
    for (const { setWhere } of upserts) {
      const { sql } = new PgDialect().sqlToQuery(setWhere)
      expect(sql).toContain('IS DISTINCT FROM excluded.')
      expect(sql).not.toContain('updated_at')
    }
    if (failed) {
      const cursors = updates.filter((payload) => 'cursor_id' in (payload as Record<string, unknown>))
      if (change === 'previous-page') {
        expect(cursors).toHaveLength(1)
        const cursor = cursors[0] as { cursor_id: string; cursor_updated_at: bigint }
        expect(cursor.cursor_id).toEndWith(':good-condition')
        expect(cursor.cursor_updated_at).toBe(BigInt(createdAt))
        expect(operations.indexOf(cacheTags.event('good-event'))).toBeLessThan(operations.indexOf(cursor.cursor_id))
      } else {
        expect(cursors).toHaveLength(0)
      }
    } else {
      expect(updates).toContainEqual(
        expect.objectContaining({ cursor_updated_at: BigInt(updatedAt), cursor_id: 'condition' }),
      )
    }
    if (change !== 'hidden-failure' && change !== 'malformed' && !seriesFailure && !rejectedOwner && !ownerRace) {
      expect(mocks.syncPayouts).toHaveBeenCalledWith('condition')
    }
    if (ownerRace) {
      expect(mocks.revalidateTag).not.toHaveBeenCalledWith(cacheTags.event('btc-15m'), { expire: 0 })
    } else if (change === 'timestamp' || change === 'creator-case' || change === 'malformed' || rejectedOwner) {
      expect(mocks.revalidateTag).not.toHaveBeenCalled()
    } else {
      expect(mocks.revalidateTag).toHaveBeenCalledWith(cacheTags.event('btc-15m'), { expire: 0 })
    }
    if (rejectedOwner) {
      expect(updates).not.toContainEqual(expect.objectContaining({ title: metadata.event.title }))
      expect(mocks.syncPayouts).not.toHaveBeenCalled()
      expect(mocks.fetch).toHaveBeenCalledTimes(2)
    }
    if (moved) {
      expect(mocks.revalidateTag).toHaveBeenCalledWith(cacheTags.event('old-event'), { expire: 0 })
      expect(mocks.revalidateTag).toHaveBeenCalledWith(cacheTags.eventsList, { expire: 0 })
      expect(mocks.revalidateTag).toHaveBeenCalledWith(cacheTags.mainTagCounts, { expire: 0 })
    }
    if (seriesFailure) {
      expect(updates).toContainEqual(expect.objectContaining({ series_slug: 'new-series' }))
      expect(mocks.revalidateTag).toHaveBeenCalledWith(cacheTags.seriesEvents('old-series'), { expire: 0 })
      expect(mocks.revalidateTag).toHaveBeenCalledWith(cacheTags.seriesEvents('new-series'), { expire: 0 })
    }
    if (priorGood) {
      expect(mocks.revalidateTag).toHaveBeenCalledWith(cacheTags.event('good-event'), { expire: 0 })
    }
  })

  it('hits the PnL subgraph and exits cleanly when no markets are returned', async () => {
    const updatePayloads: unknown[] = []
    useFakeTimers()
    jest.setSystemTime(new Date('2026-08-03T12:00:00.000Z'))
    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.loadAllowedMarketCreatorWallets.mockResolvedValue({
      data: ['0xABCDEF0000000000000000000000000000000001'],
      error: null,
    })
    mocks.loadAutoDeployNewEventsEnabled.mockResolvedValue(false)
    mocks.refreshAllowedMarketCreatorSiteSources.mockResolvedValue({
      scanned: 0,
      checked: 0,
      refreshed: 0,
      skippedFresh: 0,
      wallets: 0,
      errors: [],
    })
    mocks.select.mockImplementation(() => makeSelectChain([]))
    mocks.update.mockImplementation(() =>
      makeUpdateChain([{ id: 'sync-row' }], (payload) => updatePayloads.push(payload)),
    )
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          conditions: [],
        },
      }),
    })

    const { GET } = await import('@/app/api/sync/events/route')
    const response = await GET(
      new Request('https://example.com/api/sync/events', {
        headers: {
          authorization: 'Bearer cron-secret',
        },
      }),
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      success: true,
      message: 'No new markets to process',
      processed: 0,
      fetched: 0,
    })

    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://subgraphs-staging.kuest.com/pnl-subgraph',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
      }),
    )

    const requestBody = JSON.parse(String(mocks.fetch.mock.calls[0][1].body))
    expect(requestBody.variables.creators).toEqual(['0xabcdef0000000000000000000000000000000001'])
    expect(requestBody.variables.minCreationTimestamp).toBe('1784548800')
    expect(requestBody.query).toContain('creationTimestamp_gte: $minCreationTimestamp')
    expect(mocks.refreshAllowedMarketCreatorSiteSources).toHaveBeenCalledWith({ force: false })
    expect(mocks.update).toHaveBeenCalledTimes(3)
    expect(updatePayloads).toContainEqual({
      cursor_updated_at: 1784548800n,
      cursor_id: `0x${'0'.repeat(64)}`,
    })
  })

  it('repairs missing event images only from conditions with the event creator', async () => {
    const creator = '0xabcdef0000000000000000000000000000000001'
    const ownerAsset = 'A'.repeat(43)
    const foreignAsset = 'B'.repeat(43)
    const updates: unknown[] = []
    const ownerEvent = { id: 'owned-event', slug: 'same-slug', creator, previousIconUrl: 'old-event.png' }
    stubEnv('SUPABASE_URL', 'https://storage.example')
    stubEnv('SUPABASE_SECRET_KEY', 'fixture-only')
    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.loadAllowedMarketCreatorWallets.mockResolvedValue({ data: [creator], error: null })
    mocks.loadAutoDeployNewEventsEnabled.mockResolvedValue(false)
    mocks.refreshAllowedMarketCreatorSiteSources.mockResolvedValue({ errors: [] })
    mocks.fetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { conditions: [] } }) })
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    mocks.select.mockImplementation((fields: Record<string, unknown>) => {
      let rows: unknown[] = []
      if ('id' in fields && 'slug' in fields && 'creator' in fields) {
        const query = new PgDialect().sqlToQuery(fields.reference as SQL)
        expect(query.sql).toContain('lower(c.creator) = lower("events"."creator")')
        expect(query.sql).toContain('m.is_active AND NOT m.is_resolved')
        expect(query.sql).toContain('LIMIT 1')
        expect(Object.keys(fields)).not.toContain('metadata')
        rows = [
          { ...ownerEvent, reference: ownerAsset, attempts: 0, queuedReference: null },
          { id: 'unknown-event', slug: 'legacy', creator: null, reference: foreignAsset, attempts: 0 },
        ]
      } else if ('condition_id' in fields && 'reference' in fields) {
        expect(Object.keys(fields)).not.toContain('metadata')
        rows = [
          {
            condition_id: 'invalid-asset',
            event_id: 'owned-event',
            attempts: 0,
            reference: 'invalid-url',
            previousIconUrl: 'old-market.png',
          },
        ]
      }
      function where() {
        return Object.assign(Promise.resolve(rows), {
          limit: async () => rows,
          orderBy: (...args: unknown[]) => {
            expect(args).toHaveLength(2)
            return { limit: async () => rows }
          },
        })
      }
      return { from: () => ({ where }) }
    })
    mocks.update.mockImplementation(() => makeUpdateChain([{ id: 'sync-row' }], (payload) => updates.push(payload)))
    const { GET } = await import('@/app/api/sync/events/route')
    const response = await GET(
      new Request('https://example.com/api/sync/events', { headers: { authorization: 'Bearer cron-secret' } }),
    )
    expect(response.status).toBe(200)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.fetch).toHaveBeenCalledWith(
      `https://storage.example/storage/v1/object/public/kuest-assets/icons/source/${ownerAsset}.png`,
      expect.objectContaining({ method: 'HEAD' }),
    )
    expect(updates).toContainEqual({
      icon_url: `icons/source/${ownerAsset}.png`,
      icon_repair_at: null,
      icon_repair_attempts: 0,
      icon_repair_reference: ownerAsset,
    })
    expect(updates).not.toContainEqual(expect.objectContaining({ icon_url: `icons/source/${foreignAsset}.png` }))
    expect(updates).toContainEqual({ icon_repair_at: null, icon_repair_attempts: 1 })
  })

  it('limits retries, backs off temporary failures and parks permanently invalid references', async () => {
    const { nextImageRepairState } = await import('@/app/api/sync/events/route')
    const now = Date.parse('2026-12-29T00:00:00Z')
    expect(nextImageRepairState(0, false, now)).toEqual({ icon_repair_attempts: 1, icon_repair_at: null })
    expect(nextImageRepairState(0, true, now)).toEqual({
      icon_repair_attempts: 1,
      icon_repair_at: new Date(now + 5 * 60_000),
    })
    expect(nextImageRepairState(3, true, now)).toEqual({
      icon_repair_attempts: 4,
      icon_repair_at: new Date(now + 720 * 60_000),
    })
    expect(nextImageRepairState(5, true, now)).toEqual({ icon_repair_attempts: 6, icon_repair_at: null })
  })

  it('uses only the saved cursor after the initial sync', async () => {
    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.loadAllowedMarketCreatorWallets.mockResolvedValue({
      data: ['0xABCDEF0000000000000000000000000000000001'],
      error: null,
    })
    mocks.loadAutoDeployNewEventsEnabled.mockResolvedValue(false)
    mocks.refreshAllowedMarketCreatorSiteSources.mockResolvedValue({
      scanned: 0,
      checked: 0,
      refreshed: 0,
      skippedFresh: 0,
      wallets: 0,
      errors: [],
    })
    mocks.select.mockImplementation(() =>
      makeSelectChain([
        {
          cursor_updated_at: BigInt(1_785_758_400),
          cursor_id: '0xlast-condition',
        },
      ]),
    )
    mocks.update.mockImplementation(() => makeUpdateChain([{ id: 'sync-row' }]))
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { conditions: [] } }),
    })

    const { GET } = await import('@/app/api/sync/events/route')
    const response = await GET(
      new Request('https://example.com/api/sync/events', {
        headers: {
          authorization: 'Bearer cron-secret',
        },
      }),
    )

    expect(response.status).toBe(200)
    const requestBody = JSON.parse(String(mocks.fetch.mock.calls[0][1].body))
    expect(requestBody.variables).toEqual({
      creators: ['0xabcdef0000000000000000000000000000000001'],
      pageSize: 200,
      lastUpdatedAt: '1785758400',
      lastConditionId: '0xlast-condition',
    })
    expect(requestBody.query).not.toContain('creationTimestamp_gte')
    expect(mocks.update).toHaveBeenCalledTimes(2)
  })

  it('keeps the persisted initial cutoff when the bootstrap resumes in a later invocation', async () => {
    const updatePayloads: unknown[] = []
    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.loadAllowedMarketCreatorWallets.mockResolvedValue({
      data: ['0xABCDEF0000000000000000000000000000000001'],
      error: null,
    })
    mocks.loadAutoDeployNewEventsEnabled.mockResolvedValue(false)
    mocks.refreshAllowedMarketCreatorSiteSources.mockResolvedValue({
      scanned: 0,
      checked: 0,
      refreshed: 0,
      skippedFresh: 0,
      wallets: 0,
      errors: [],
    })
    mocks.select.mockImplementation(() =>
      makeSelectChain([
        {
          cursor_updated_at: BigInt(1_785_758_400),
          cursor_id: 'initial-market-sync:1784548800:0xlast-condition',
        },
      ]),
    )
    mocks.update.mockImplementation(() =>
      makeUpdateChain([{ id: 'sync-row' }], (payload) => updatePayloads.push(payload)),
    )
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { conditions: [] } }),
    })

    const { GET } = await import('@/app/api/sync/events/route')
    const response = await GET(
      new Request('https://example.com/api/sync/events', {
        headers: {
          authorization: 'Bearer cron-secret',
        },
      }),
    )

    expect(response.status).toBe(200)
    const requestBody = JSON.parse(String(mocks.fetch.mock.calls[0][1].body))
    expect(requestBody.variables).toEqual({
      creators: ['0xabcdef0000000000000000000000000000000001'],
      pageSize: 200,
      lastUpdatedAt: '1785758400',
      lastConditionId: '0xlast-condition',
      minCreationTimestamp: '1784548800',
    })
    expect(requestBody.query).toContain('creationTimestamp_gte: $minCreationTimestamp')
    expect(updatePayloads).toContainEqual({
      cursor_updated_at: BigInt(1_785_758_400),
      cursor_id: '0xlast-condition',
    })
  })

  it('persists the initial cutoff with the cursor when the bootstrap reaches the time limit', async () => {
    useFakeTimers()
    jest.setSystemTime(new Date('2026-08-03T12:00:00.000Z'))
    const now = Date.parse('2026-08-03T12:00:00.000Z')
    const dateNow = spyOn(Date, 'now')
    dateNow
      .mockReturnValueOnce(now)
      .mockReturnValueOnce(now)
      .mockReturnValueOnce(now)
      .mockReturnValueOnce(now)
      .mockReturnValue(now + 250_000)

    const updatePayloads: unknown[] = []
    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.loadAllowedMarketCreatorWallets.mockResolvedValue({
      data: ['0xabcdef0000000000000000000000000000000001'],
      error: null,
    })
    mocks.loadAutoDeployNewEventsEnabled.mockResolvedValue(false)
    mocks.refreshAllowedMarketCreatorSiteSources.mockResolvedValue({
      scanned: 0,
      checked: 0,
      refreshed: 0,
      skippedFresh: 0,
      wallets: 0,
      errors: [],
    })
    mocks.select.mockImplementation(() => makeSelectChain([]))
    mocks.update.mockImplementation(() =>
      makeUpdateChain([{ id: 'sync-row' }], (payload) => updatePayloads.push(payload)),
    )
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          conditions: [
            {
              id: '0xfirst-condition',
              oracle: null,
              questionId: null,
              resolved: false,
              metadataHash: null,
              creator: null,
              creationTimestamp: '1785758300',
              updatedAt: '1785758300',
            },
            {
              id: '0xsecond-condition',
              oracle: '0xoracle',
              questionId: '0xquestion',
              resolved: false,
              metadataHash: 'metadata-hash',
              creator: '0xabcdef0000000000000000000000000000000001',
              creationTimestamp: '1785758400',
              updatedAt: '1785758400',
            },
          ],
        },
      }),
    })

    const { GET } = await import('@/app/api/sync/events/route')
    const response = await GET(
      new Request('https://example.com/api/sync/events', {
        headers: {
          authorization: 'Bearer cron-secret',
        },
      }),
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      fetched: 2,
      processed: 0,
      timeLimitReached: true,
    })
    expect(updatePayloads).toContainEqual({
      cursor_updated_at: BigInt(1_785_758_300),
      cursor_id: 'initial-market-sync:1784548800:0xfirst-condition',
    })
  })

  it.each([200, 404, 503])('handles Assets metadata HTTP %i before persisting market rows', async (assetStatus) => {
    const assetsOrigin = assetStatus === 200 ? 'https://assets.kuest.com' : 'https://assets.operator.example'
    stubEnv('ASSETS_URL', assetsOrigin)
    useFakeTimers()
    jest.setSystemTime(new Date('2026-08-03T12:00:00.000Z'))
    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.loadAllowedMarketCreatorWallets.mockResolvedValue({
      data: ['0xabcdef0000000000000000000000000000000001'],
      error: null,
    })
    mocks.loadAutoDeployNewEventsEnabled.mockResolvedValue(false)
    mocks.refreshAllowedMarketCreatorSiteSources.mockResolvedValue({
      scanned: 0,
      checked: 0,
      refreshed: 0,
      skippedFresh: 0,
      wallets: 0,
      errors: [],
    })
    mocks.select.mockImplementation(() => makeSelectChain([]))
    const updatePayloads: Array<Record<string, unknown>> = []
    mocks.update.mockImplementation(() =>
      makeUpdateChain([{ id: 'sync-row' }], (payload) => updatePayloads.push(payload as Record<string, unknown>)),
    )
    mocks.fetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            conditions: [
              {
                id: '0xcondition',
                oracle: '0xoracle',
                questionId: '0xquestion',
                resolved: false,
                metadataHash: 'A'.repeat(43),
                creator: '0xabcdef0000000000000000000000000000000001',
                creationTimestamp: '1785758400',
                updatedAt: '1785758400',
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce(
        assetStatus === 200
          ? Response.json({
              name: 'Expired market',
              slug: 'expired-market',
              end_time: '2026-08-01T00:00:00.000Z',
              event: {
                title: 'Expired event',
                slug: 'expired-event',
                end_time: '2026-08-01T00:00:00.000Z',
              },
            })
          : new Response(null, { status: assetStatus }),
      )

    const { GET } = await import('@/app/api/sync/events/route')
    const response = await GET(
      new Request('https://example.com/api/sync/events', {
        headers: {
          authorization: 'Bearer cron-secret',
        },
      }),
    )

    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.fetch.mock.calls[1][0]).toBe(`${assetsOrigin}/${'A'.repeat(43)}`)
    if (assetStatus === 503) {
      expect(response.status).toBe(500)
      expect(updatePayloads.some((payload) => 'cursor_id' in payload)).toBe(false)
      return
    }

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      processed: 0,
      fetched: 1,
      skippedCreators: 0,
      skippedExpired: assetStatus === 200 ? 1 : 0,
      errors: assetStatus === 404 ? 1 : 0,
      timeLimitReached: false,
    })
    expect(updatePayloads).toContainEqual({
      cursor_updated_at: BigInt(1_785_758_400),
      cursor_id: 'initial-market-sync:1784548800:0xcondition',
    })
  })
})
