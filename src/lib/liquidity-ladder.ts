import type { Market } from '@/types'

import { MAX_ORDER_SUBMISSION_ORDERS, OUTCOME_INDEX } from '@/lib/constants'
import { isChainlinkMarketEnded } from '@/lib/mirror-resolution'
import { calculateBuyOrderFundingRequirement } from '@/lib/orders/validation'

const LIQUIDITY_LADDER_ORDERS_PER_LEVEL = 2
export const MAX_LIQUIDITY_LADDER_LEVELS = Math.floor(MAX_ORDER_SUBMISSION_ORDERS / LIQUIDITY_LADDER_ORDERS_PER_LEVEL)
const MIN_LIQUIDITY_PRICE_CENTS = 1
const MAX_LIQUIDITY_PRICE_CENTS = 99

export interface LiquidityLadderOrder {
  outcomeIndex: typeof OUTCOME_INDEX.YES | typeof OUTCOME_INDEX.NO
  priceCents: number
  shares: number
}

interface BuildLiquidityLadderArgs {
  centerPriceCents: number
  levelsPerSide: number
  priceStepCents: number
  budgetUsdc: number
}

function clampInteger(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, Math.round(value)))
}

export function buildLiquidityLadder({
  centerPriceCents,
  levelsPerSide,
  priceStepCents,
  budgetUsdc,
}: BuildLiquidityLadderArgs): LiquidityLadderOrder[] {
  if (
    !Number.isFinite(centerPriceCents) ||
    !Number.isFinite(levelsPerSide) ||
    !Number.isFinite(priceStepCents) ||
    !Number.isFinite(budgetUsdc) ||
    budgetUsdc <= 0
  ) {
    return []
  }

  const center = clampInteger(centerPriceCents, MIN_LIQUIDITY_PRICE_CENTS, MAX_LIQUIDITY_PRICE_CENTS)
  const levelCount = clampInteger(levelsPerSide, 1, MAX_LIQUIDITY_LADDER_LEVELS)
  const step = clampInteger(priceStepCents, 1, MAX_LIQUIDITY_PRICE_CENTS)
  function buildOutcomePrices(outcomeCenter: number) {
    return [
      ...new Set(
        Array.from({ length: levelCount }, (_, index) =>
          Math.max(MIN_LIQUIDITY_PRICE_CENTS, outcomeCenter - step * (index + 1)),
        ),
      ),
    ]
  }

  const yesPrices = buildOutcomePrices(center)
  const noPrices = buildOutcomePrices(100 - center)
  const totalPriceCents = [...yesPrices, ...noPrices].reduce((total, price) => total + price, 0)
  const budgetCents = Math.round(budgetUsdc * 100)
  const shares = Math.floor((budgetCents * 100) / totalPriceCents) / 100
  if (shares <= 0) {
    return []
  }

  return [
    ...yesPrices.map((priceCents) => ({ outcomeIndex: OUTCOME_INDEX.YES, priceCents, shares })),
    ...noPrices.map((priceCents) => ({ outcomeIndex: OUTCOME_INDEX.NO, priceCents, shares })),
  ]
}

export function getLiquidityLadderRequiredBalance(orders: LiquidityLadderOrder[]) {
  const bidCost = orders.reduce((total, order) => total + (order.shares * order.priceCents) / 100, 0)
  return Number(calculateBuyOrderFundingRequirement(bidCost).toFixed(6))
}

export function getLiquidityLadderPreview(
  orders: LiquidityLadderOrder[],
  outcomeIndex: LiquidityLadderOrder['outcomeIndex'],
) {
  return orders.map((order) => {
    const isBid = order.outcomeIndex === outcomeIndex
    return {
      side: isBid ? ('buy' as const) : ('sell' as const),
      priceCents: isBid ? order.priceCents : 100 - order.priceCents,
      shares: order.shares,
    }
  })
}

export function canProvideMarketLiquidity(market: Market, nowMs: number) {
  const yesOutcome = market.outcomes.find((outcome) => outcome.outcome_index === OUTCOME_INDEX.YES)
  const noOutcome = market.outcomes.find((outcome) => outcome.outcome_index === OUTCOME_INDEX.NO)

  return Boolean(
    market.is_active &&
    !market.is_resolved &&
    !market.condition?.resolved &&
    market.accepting_orders !== false &&
    market.outcomes.length === 2 &&
    yesOutcome?.token_id &&
    noOutcome?.token_id &&
    !isChainlinkMarketEnded(market, nowMs),
  )
}
