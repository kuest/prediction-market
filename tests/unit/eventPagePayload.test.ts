import { describe, expect, it } from 'bun:test'

import type { Event } from '@/types'

import { compactEventPagePayload } from '@/lib/event-page-payload'
import { readVisibleMarketClarifications } from '@/lib/market-clarifications'
import { getMarketEndTimestamp, getMirrorResolutionType } from '@/lib/mirror-resolution'

const outcome = {
  condition_id: 'condition',
  token_id: 'token',
  outcome_text: 'Up',
  outcome_index: 0,
  is_winning_outcome: true,
  payout_value: 1,
  buy_price: 1,
  sell_price: 1,
  last_trade_price: 1,
}
const visibleMetadata = {
  mirror_resolution_type: 'chainlink',
  mirror_oracle_address: 'oracle',
  end_time: '2026-12-25T15:00:00Z',
  short_title: 'Up or Down',
  tweet_count: 42,
  resolution_type: 'uma_moov2',
  resolution_adapter_address: 'adapter',
  neg_risk_request_id: 'request',
  market_clarifications: [{ id: 1, state: 'success', showInFrontend: true, content: 'Use the original price' }],
}
const metadata = {
  ...visibleMetadata,
  event: { title: 'Bitcoin Up or Down', slug: 'btc-updown', description: 'Original event rules '.repeat(40) },
  sports: { event: { teams: ['home', 'away'] }, market: { source_payload: 'provider details '.repeat(40) } },
  outcomes: ['Up', 'Down'],
}

function makeEvent(rawMetadata: unknown) {
  return {
    id: 'event',
    slug: 'btc-updown',
    status: 'resolved',
    title: 'Bitcoin Up or Down',
    rules: 'Public event rules',
    tags: [{ id: 2, name: 'Crypto', slug: 'crypto', isMainCategory: true }],
    markets: [
      {
        condition_id: 'condition',
        slug: 'market',
        title: 'Bitcoin Up or Down',
        market_rules: 'Public market rules',
        metadata: rawMetadata,
        sports_market_type: 'moneyline',
        sports: { sports_market_type: 'moneyline', sports_source_payload: 'provider details '.repeat(40) },
        condition: {
          id: 'condition',
          resolved: true,
          oracle: 'oracle',
          payout_numerators: [1, 0],
          outcomes: [outcome],
        },
        outcomes: [outcome],
      },
    ],
  } as unknown as Event
}

function size(event: Event) {
  return Buffer.byteLength(JSON.stringify(event))
}

describe('event page client payload', () => {
  it.each([metadata, JSON.stringify(metadata)])('retains public data and removes duplicates', (rawMetadata) => {
    const original = makeEvent(rawMetadata)
    const snapshot = JSON.stringify(original)
    const compact = compactEventPagePayload(original)
    const market = compact.markets[0]!
    const originalMarket = original.markets[0]!

    expect(JSON.stringify(original)).toBe(snapshot)
    expect(compact).toMatchObject({ id: original.id, slug: original.slug, rules: original.rules, tags: original.tags })
    expect(market.outcomes).toBe(originalMarket.outcomes)
    expect(market.market_rules).toBe(originalMarket.market_rules)
    expect(market.sports_market_type).toBe('moneyline')
    expect(market.condition).toEqual({ id: 'condition', resolved: true, oracle: 'oracle', payout_numerators: [1, 0] })
    expect(market).not.toHaveProperty('sports')
    expect(market.metadata).toEqual(typeof rawMetadata === 'string' ? JSON.stringify(visibleMetadata) : visibleMetadata)
    expect(getMirrorResolutionType(market)).toBe(getMirrorResolutionType(originalMarket))
    expect(getMarketEndTimestamp(market)).toBe(getMarketEndTimestamp(originalMarket))
    expect(readVisibleMarketClarifications(market.metadata)).toEqual(
      readVisibleMarketClarifications(originalMarket.metadata),
    )
    expect(size(compact)).toBeLessThan(size(original))
  })

  it.each([[null], [undefined], ['invalid JSON'], ['null'], [[]]])('preserves unknown metadata', (rawMetadata) => {
    expect(compactEventPagePayload(makeEvent(rawMetadata)).markets[0]?.metadata).toBe(rawMetadata)
  })
})
