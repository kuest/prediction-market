interface SettlementOutcome {
  outcome_index?: number | string | null
  payout_value?: number | string | null
  token_id?: string | null
}

interface SettlementMarket {
  is_resolved?: boolean | null
  condition?: {
    resolved?: boolean | null
    outcome_slot_count?: number | string | null
    resolution_status?: string | null
    resolution_flagged?: boolean | null
    resolution_paused?: boolean | null
    outcomes?: SettlementOutcome[]
  } | null
  outcomes?: SettlementOutcome[]
}

export function getMarketSettlementPayouts(market: SettlementMarket) {
  const condition = market.condition
  const status = condition?.resolution_status?.trim().toLowerCase()
  if (
    market.is_resolved !== true ||
    !condition ||
    condition.resolved === false ||
    condition.resolution_flagged ||
    condition.resolution_paused ||
    (status && !['resolved', 'finalized', 'settled'].includes(status))
  ) {
    return null
  }

  const outcomes = market.outcomes ?? condition.outcomes ?? []
  const payouts = new Map<number, number>()
  for (const outcome of outcomes) {
    if (
      outcome.outcome_index == null ||
      outcome.payout_value == null ||
      (typeof outcome.payout_value === 'string' && !outcome.payout_value.trim())
    ) {
      return null
    }
    const index = Number(outcome.outcome_index)
    const payout = Number(outcome.payout_value)
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      !Number.isFinite(payout) ||
      payout < 0 ||
      payout > 1 ||
      payouts.has(index)
    ) {
      return null
    }
    payouts.set(index, payout)
  }
  const sum = [...payouts.values()].reduce((total, payout) => total + payout, 0)
  const slotCount = Number(condition.outcome_slot_count ?? 0)
  const contiguous = Array.from({ length: payouts.size }, (_, index) => payouts.has(index)).every(Boolean)
  return payouts.size >= 2 && contiguous && (!slotCount || payouts.size === slotCount) && Math.abs(sum - 1) <= 0.00001
    ? payouts
    : null
}

export function needsLiveMarketPrices(market: SettlementMarket) {
  return getMarketSettlementPayouts(market) === null
}

export function getOpenMarketOrderBookTokenIds(markets: SettlementMarket[]) {
  return [
    ...new Set(
      markets
        .filter((market) => !market.is_resolved && !market.condition?.resolved)
        .flatMap((market) =>
          (market.outcomes ?? []).flatMap((outcome) => (outcome.token_id ? [outcome.token_id] : [])),
        ),
    ),
  ]
}

export function filterLiveMarketPriceOverrides(
  markets: Array<SettlementMarket & { condition_id: string }>,
  overrides: Record<string, number>,
) {
  const result: Record<string, number> = {}
  for (const market of markets) {
    const price = overrides[market.condition_id]
    if (price != null && needsLiveMarketPrices(market)) {
      result[market.condition_id] = price
    }
  }
  return result
}
