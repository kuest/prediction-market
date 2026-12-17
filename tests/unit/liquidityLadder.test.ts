import { describe, expect, it } from 'bun:test'

import type { Market } from '@/types'

import { MAX_ORDER_SUBMISSION_ORDERS, ORDER_SIDE, ORDER_TYPE } from '@/lib/constants'
import {
  buildLiquidityLadder,
  canProvideMarketLiquidity,
  getLiquidityLadderPreview,
  getLiquidityLadderRequiredBalance,
  MAX_LIQUIDITY_LADDER_LEVELS,
} from '@/lib/liquidity-ladder'
import { calculateOrderAmounts } from '@/lib/orders'

describe('liquidity ladder', () => {
  it('submits only buys and previews their complementary asks', () => {
    const orders = buildLiquidityLadder({
      centerPriceCents: 60,
      levelsPerSide: 2,
      priceStepCents: 2,
      budgetUsdc: 9.4,
    })

    expect(orders).toEqual([
      { outcomeIndex: 0, priceCents: 58, shares: 5 },
      { outcomeIndex: 0, priceCents: 56, shares: 5 },
      { outcomeIndex: 1, priceCents: 38, shares: 5 },
      { outcomeIndex: 1, priceCents: 36, shares: 5 },
    ])
    expect(getLiquidityLadderPreview(orders, 0)).toEqual([
      { side: 'buy', priceCents: 58, shares: 5 },
      { side: 'buy', priceCents: 56, shares: 5 },
      { side: 'sell', priceCents: 62, shares: 5 },
      { side: 'sell', priceCents: 64, shares: 5 },
    ])
    expect(getLiquidityLadderPreview(orders, 1)).toEqual([
      { side: 'sell', priceCents: 42, shares: 5 },
      { side: 'sell', priceCents: 44, shares: 5 },
      { side: 'buy', priceCents: 38, shares: 5 },
      { side: 'buy', priceCents: 36, shares: 5 },
    ])
    expect(getLiquidityLadderRequiredBalance(orders)).toBe(9.588)
  })

  it('deduplicates one-cent bids and their mirrored asks at market edges', () => {
    const orders = buildLiquidityLadder({
      centerPriceCents: 1,
      levelsPerSide: 3,
      priceStepCents: 1,
      budgetUsdc: 5.84,
    })

    expect(orders).toEqual([
      { outcomeIndex: 0, priceCents: 1, shares: 2 },
      { outcomeIndex: 1, priceCents: 98, shares: 2 },
      { outcomeIndex: 1, priceCents: 97, shares: 2 },
      { outcomeIndex: 1, priceCents: 96, shares: 2 },
    ])
    expect(getLiquidityLadderPreview(orders, 1).filter((order) => order.side === 'sell')).toEqual([
      { side: 'sell', priceCents: 99, shares: 2 },
    ])
    expect(getLiquidityLadderRequiredBalance(orders)).toBe(5.9568)
  })

  it('caps the number of physical orders at the API batch limit', () => {
    const orders = buildLiquidityLadder({
      centerPriceCents: 50,
      levelsPerSide: 99,
      priceStepCents: 1,
      budgetUsdc: 1000,
    })

    expect(MAX_LIQUIDITY_LADDER_LEVELS).toBe(Math.floor(MAX_ORDER_SUBMISSION_ORDERS / 2))
    expect(orders).toHaveLength(MAX_LIQUIDITY_LADDER_LEVELS * 2)
    expect(orders.length).toBeLessThanOrEqual(MAX_ORDER_SUBMISSION_ORDERS)
  })

  it.each([
    { centerPriceCents: Number.NaN },
    { levelsPerSide: Number.POSITIVE_INFINITY },
    { priceStepCents: Number.NaN },
  ])('rejects non-finite ladder inputs: %o', (invalidInput) => {
    expect(
      buildLiquidityLadder({
        centerPriceCents: 50,
        levelsPerSide: 3,
        priceStepCents: 2,
        budgetUsdc: 100,
        ...invalidInput,
      }),
    ).toEqual([])
  })

  it('rounds shares down and keeps the buy orders within the budget', () => {
    const orders = buildLiquidityLadder({
      centerPriceCents: 50,
      levelsPerSide: 5,
      priceStepCents: 1,
      budgetUsdc: 1000,
    })

    expect(orders).toHaveLength(10)
    expect(orders.every((order) => order.shares === 212.76)).toBe(true)
    const makerAmount = orders.reduce(
      (total, order) =>
        total +
        calculateOrderAmounts({
          side: ORDER_SIDE.BUY,
          orderType: ORDER_TYPE.LIMIT,
          amount: '',
          limitPrice: String(order.priceCents),
          limitShares: String(order.shares),
        }).makerAmount,
      0n,
    )
    expect(makerAmount).toBe(999_972_000n)
    expect(makerAmount <= 1_000_000_000n).toBe(true)
  })

  it('only enables provisioning while a binary market can accept orders', () => {
    const market = {
      is_active: true,
      is_resolved: false,
      accepting_orders: true,
      metadata: null,
      condition: { resolved: false },
      outcomes: [
        { outcome_index: 0, token_id: 'yes' },
        { outcome_index: 1, token_id: 'no' },
      ],
    } as Market

    expect(canProvideMarketLiquidity(market, Date.now())).toBe(true)
    expect(canProvideMarketLiquidity({ ...market, accepting_orders: false }, Date.now())).toBe(false)
    expect(canProvideMarketLiquidity({ ...market, is_resolved: true }, Date.now())).toBe(false)
    expect(
      canProvideMarketLiquidity(
        {
          ...market,
          end_time: '2026-01-01T00:00:00.000Z',
          metadata: { mirror_resolution_type: 'chainlink' },
        },
        Date.parse('2026-01-01T00:00:01.000Z'),
      ),
    ).toBe(false)
  })
})
