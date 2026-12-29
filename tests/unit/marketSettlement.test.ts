import { describe, expect, it } from 'bun:test'

import {
  filterLiveMarketPriceOverrides,
  getMarketSettlementPayouts,
  needsLiveMarketPrices,
} from '@/lib/market-settlement'

function outcome(index: number, payout: number | string | null) {
  return { outcome_index: index, payout_value: payout }
}
const settled = { is_resolved: true, condition: { resolved: true, resolution_status: 'resolved' } }

describe('persisted market settlement', () => {
  it.each([
    [1, 0],
    [0, 1],
    [0.5, 0.5],
    [0.25, 0.75],
  ])('retains exact payouts %j', (yes, no) => {
    const market = { ...settled, outcomes: [outcome(0, yes), outcome(1, no)] }
    expect(getMarketSettlementPayouts(market)?.get(0)).toBe(yes)
    expect(getMarketSettlementPayouts(market)?.get(1)).toBe(no)
    expect(needsLiveMarketPrices(market)).toBe(false)
  })

  it.each([
    { ...settled, is_resolved: false },
    { ...settled, condition: { resolved: false } },
    { ...settled, condition: { resolved: true, resolution_status: 'disputed' } },
    { ...settled, condition: { resolved: true, resolution_status: 'pending' } },
    { ...settled, condition: { resolved: true, resolution_flagged: true } },
  ])('preserves live pricing for unsettled or uncertain records', (market) => {
    expect(needsLiveMarketPrices({ ...market, outcomes: [outcome(0, 1), outcome(1, 0)] })).toBe(true)
  })

  it('discards a cached live override immediately when a market settles without dropping mixed live markets', () => {
    const live = { condition_id: 'first', is_resolved: false, outcomes: [outcome(0, 0), outcome(1, 1)] }
    const active = { ...live, condition_id: 'second' }
    const disputed = {
      ...settled,
      condition_id: 'third',
      outcomes: live.outcomes,
      condition: { resolved: true, resolution_status: 'disputed' },
    }
    const cached = { first: 0.7, second: 0, third: 0.3 }
    expect(filterLiveMarketPriceOverrides([live, active, disputed], cached)).toEqual(cached)
    expect(filterLiveMarketPriceOverrides([{ ...live, ...settled }, active, disputed], cached)).toEqual({
      second: 0,
      third: 0.3,
    })
  })

  it('does not infer payouts from incomplete or invalid data', () => {
    for (const outcomes of [[outcome(0, 1), outcome(1, null)], [outcome(0, 0), outcome(1, 0)], [outcome(0, 1)]]) {
      expect(needsLiveMarketPrices({ ...settled, outcomes })).toBe(true)
    }
  })
})
