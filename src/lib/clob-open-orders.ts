import type { ClobOrderType, UserOpenOrder } from '@/types'

import { MICRO_UNIT } from '@/lib/constants'

interface ClobOpenOrderLike {
  asset_id?: string | null
  created_at: string | number
  expiration?: string | number | null
  id: string
  market?: string | null
  original_size?: string | number | null
  outcome?: string | null
  order_type?: string | null
  price?: string | number | null
  side?: string | null
  size_matched?: string | number | null
  status?: string | null
}

export class ClobOpenOrdersUnavailableError extends Error {}

export class OpenOrderMetadataUnavailableError extends Error {}

export interface OpenOrderOutcomeMeta {
  conditionId: string
  index: number
  text: string
}

function normalizeClobOrderType(value?: string | null): ClobOrderType {
  switch (value) {
    case 'FAK':
    case 'FOK':
    case 'GTD':
    case 'GTC':
      return value
    default:
      return 'GTC'
  }
}

export function mapClobOpenOrder<TMarket extends UserOpenOrder['market'], TOrder extends ClobOpenOrderLike>(
  order: TOrder,
  marketMap: Map<string, TMarket>,
  outcomeMap: Map<string, OpenOrderOutcomeMeta>,
): (UserOpenOrder & { market: TMarket }) | null {
  const marketMeta = marketMap.get(normalizeClobId(order.market))
  if (!marketMeta) {
    return null
  }

  const outcomeMeta = resolveClobOrderOutcome(order, outcomeMap)
  if (!outcomeMeta || normalizeClobId(outcomeMeta.conditionId) !== normalizeClobId(order.market)) {
    throw new OpenOrderMetadataUnavailableError('Open order outcome metadata is unavailable.')
  }
  const side = order.side === 'SELL' ? 'sell' : 'buy'
  const priceValue = clampClobNumber(parseClobNumber(order.price), 0, 1)
  const totalShares = Math.max(parseClobNumber(order.original_size), 0)
  const filledShares = Math.max(parseClobNumber(order.size_matched), 0)
  const { makerAmount, takerAmount } = calculateClobAmounts(totalShares, priceValue, side)
  const expiry = order.expiration == null || order.expiration === '' ? null : parseClobNumber(order.expiration)

  return {
    id: order.id,
    side,
    type: normalizeClobOrderType(order.order_type),
    status: order.status || 'live',
    price: priceValue,
    maker_amount: makerAmount,
    taker_amount: takerAmount,
    size_matched: Math.round(filledShares * MICRO_UNIT),
    created_at:
      typeof order.created_at === 'number' ? new Date(order.created_at * 1000).toISOString() : order.created_at,
    expiration: typeof expiry === 'number' && Number.isFinite(expiry) ? expiry : null,
    outcome: {
      index: outcomeMeta.index,
      text: outcomeMeta.text,
    },
    market: marketMeta,
  }
}

function resolveClobOrderOutcome<TOrder extends Pick<ClobOpenOrderLike, 'asset_id' | 'outcome'>>(
  order: TOrder,
  outcomeMap: Map<string, OpenOrderOutcomeMeta>,
) {
  const candidates = [order.asset_id || order.outcome]

  for (const candidate of candidates) {
    const normalized = normalizeClobId(candidate)
    if (!normalized) {
      continue
    }

    if (outcomeMap.has(normalized)) {
      return outcomeMap.get(normalized)
    }

    if (normalized.includes(':')) {
      const [base] = normalized.split(':')
      if (base && outcomeMap.has(base)) {
        return outcomeMap.get(base)
      }
    }
  }

  return undefined
}

function calculateClobAmounts(totalShares: number, price: number, side: 'buy' | 'sell') {
  const sharesMicro = Math.round(totalShares * MICRO_UNIT)
  const valueMicro = Math.round(totalShares * price * MICRO_UNIT)

  if (side === 'buy') {
    return {
      makerAmount: valueMicro,
      takerAmount: sharesMicro,
    }
  }

  return {
    makerAmount: sharesMicro,
    takerAmount: valueMicro,
  }
}

export function normalizeClobId(value?: string | null) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function parseClobNumber(value?: string | number | null) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0
  }

  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }

  return 0
}

function clampClobNumber(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) {
    return min
  }

  return Math.min(Math.max(value, min), max)
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isOrderQuantity(value: unknown): boolean {
  return (typeof value === 'number' || isNonemptyString(value)) && Number.isFinite(Number(value)) && Number(value) >= 0
}

function isClobOpenOrder(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false
  }
  const order = value as Record<string, unknown>
  return (
    isNonemptyString(order.id) &&
    isNonemptyString(order.market) &&
    isNonemptyString(order.asset_id) &&
    (isNonemptyString(order.created_at) ||
      (typeof order.created_at === 'number' && Number.isFinite(new Date(order.created_at * 1000).getTime()))) &&
    (order.side === 'BUY' || order.side === 'SELL') &&
    isOrderQuantity(order.original_size) &&
    isOrderQuantity(order.size_matched) &&
    Number(order.size_matched) <= Number(order.original_size) &&
    isOrderQuantity(order.price) &&
    Number(order.price) <= 1
  )
}

export function normalizeClobOpenOrdersResponse<TOrder>(result: unknown) {
  const wrapped = result && typeof result === 'object' ? (result as Record<string, unknown>) : null
  const data = Array.isArray(result) ? result : wrapped?.data
  const nextCursor = Array.isArray(result) ? '' : wrapped?.next_cursor
  if (
    !Array.isArray(data) ||
    typeof nextCursor !== 'string' ||
    nextCursor !== nextCursor.trim() ||
    data.some((order) => !isClobOpenOrder(order))
  ) {
    throw new ClobOpenOrdersUnavailableError('Invalid open orders response.')
  }
  return { data: data as TOrder[], next_cursor: nextCursor }
}
