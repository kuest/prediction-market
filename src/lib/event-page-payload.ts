import type { Event, Market } from '@/types'

function compactMarketMetadata(metadata: unknown) {
  const serialized = typeof metadata === 'string'
  let value = metadata
  if (serialized) {
    try {
      value = JSON.parse(metadata)
    } catch {
      return metadata
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return metadata
  }

  const { event: _event, sports: _sports, outcomes: _outcomes, ...remaining } = value as Record<string, unknown>
  return serialized ? JSON.stringify(remaining) : remaining
}

function compactMarket(rawMarket: Market) {
  const { sports: _sports, condition, ...market } = rawMarket as Market & { sports?: unknown }
  const { outcomes: _outcomes, ...conditionFields } = (condition ?? {}) as Market['condition'] & { outcomes?: unknown }
  return {
    ...market,
    metadata: compactMarketMetadata(market.metadata),
    condition: condition ? conditionFields : condition,
  }
}

export function compactEventPagePayload(event: Event): Event {
  return { ...event, markets: event.markets.map(compactMarket) }
}
