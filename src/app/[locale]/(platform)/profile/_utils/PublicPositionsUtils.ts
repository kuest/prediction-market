import type { PublicClient } from 'viem'

import { erc1155Abi } from 'viem'

import type { MergeableMarket } from '@/app/[locale]/(platform)/profile/_components/MergePositionsDialog'
import type { PublicPosition } from '@/app/[locale]/(platform)/profile/_components/PublicPositionItem'
import type {
  ConditionShares,
  MarketStatusFilter,
  PositionsTotals,
  SortDirection,
  SortOption,
} from '@/app/[locale]/(platform)/profile/_types/PublicPositionsTypes'
import type { ViemRpcUrls } from '@/lib/viem-network'

import { createConditionalTokenBalanceClient, normalizeSharesFromBalance } from '@/lib/conditional-token-balances'
import { MICRO_UNIT, OUTCOME_INDEX } from '@/lib/constants'
import { CONDITIONAL_TOKENS_CONTRACT } from '@/lib/contracts'
import { formatCurrency } from '@/lib/formatters'
import { defaultViemRpcUrls } from '@/lib/viem-network'

export interface DataApiPosition {
  proxyWallet?: string
  asset?: string
  conditionId?: string
  size?: number
  avgPrice?: number
  initialValue?: number
  currentValue?: number
  curPrice?: number
  cashPnl?: number
  totalBought?: number
  realizedPnl?: number
  percentPnl?: number
  percentRealizedPnl?: number
  redeemable?: boolean
  mergeable?: boolean
  isResolved?: boolean
  is_resolved?: boolean
  title?: string
  slug?: string
  icon?: string
  eventSlug?: string
  outcome?: string
  outcomeIndex?: number | string | null
  outcome_index?: number | string | null
  oppositeOutcome?: string
  oppositeAsset?: string
  timestamp?: number
  negativeRisk?: boolean
  negative_risk?: boolean
}

let publicClient: PublicClient | null = null
let publicClientRpcUrlsKey: string | null = null

function getPublicClient(rpcUrls: ViemRpcUrls) {
  const rpcUrlsKey = rpcUrls.join(',')
  if (!publicClient || publicClientRpcUrlsKey !== rpcUrlsKey) {
    publicClient = createConditionalTokenBalanceClient(rpcUrls)
    publicClientRpcUrlsKey = rpcUrlsKey
  }

  return publicClient
}

export function formatCurrencyValue(value?: number) {
  return Number.isFinite(value) ? formatCurrency(value ?? 0) : '—'
}

export function getOutcomeLabel(position: PublicPosition) {
  if (position.outcome && position.outcome.trim()) {
    return position.outcome
  }
  return position.outcomeIndex === OUTCOME_INDEX.NO ? 'No' : 'Yes'
}

export function getOutcomeBadgeColorClassName(position: Pick<PublicPosition, 'outcome' | 'outcomeIndex'>) {
  if (typeof position.outcomeIndex === 'number' && Number.isFinite(position.outcomeIndex)) {
    return position.outcomeIndex === OUTCOME_INDEX.YES ? 'bg-yes/15 text-yes' : 'bg-no/15 text-no'
  }

  const normalizedOutcome = position.outcome?.trim().toLowerCase()
  if (!normalizedOutcome) {
    return 'bg-yes/15 text-yes'
  }

  return normalizedOutcome === 'yes' || normalizedOutcome === 'up' || normalizedOutcome === 'true'
    ? 'bg-yes/15 text-yes'
    : 'bg-no/15 text-no'
}

function getTradeValue(position: PublicPosition) {
  const avgPrice = normalizePositionPrice(position.avgPrice)
  return (position.size ?? 0) * (avgPrice ?? 0)
}

export function getValue(position: PublicPosition) {
  const size = Number(position.size)
  if (!Number.isFinite(size) || size <= 0) {
    const currentValue = Number(position.currentValue)
    if (Number.isFinite(currentValue)) {
      return currentValue
    }
    return 0
  }

  const curPrice = normalizePositionPrice(position.curPrice)
  if (typeof curPrice === 'number' && curPrice > 0) {
    return size * curPrice
  }

  const currentValue = Number(position.currentValue)
  if (Number.isFinite(currentValue)) {
    return currentValue
  }

  const avgPrice = normalizePositionPrice(position.avgPrice)
  if (typeof avgPrice === 'number') {
    return size * avgPrice
  }

  return 0
}

export function getLatestPrice(position: PublicPosition) {
  const curPrice = normalizePositionPrice(position.curPrice)
  if (typeof curPrice === 'number') {
    return curPrice
  }

  const avgPrice = normalizePositionPrice(position.avgPrice)
  if (typeof avgPrice === 'number') {
    return avgPrice
  }

  const size = Number(position.size)
  const currentValue = Number(position.currentValue)
  if (Number.isFinite(size) && size > 0 && Number.isFinite(currentValue)) {
    return currentValue / size
  }

  return 0
}

export function getClosedPositionMetrics(position: PublicPosition) {
  const totalBought = Number.isFinite(position.totalBought) ? Math.max(0, position.totalBought ?? 0) : 0
  const derivedTotalTraded = totalBought * (normalizePositionPrice(position.avgPrice) ?? 0)
  const totalTraded = Number.isFinite(position.initialValue)
    ? Math.max(0, position.initialValue ?? 0)
    : derivedTotalTraded
  const realizedPnl = Number.isFinite(position.realizedPnl) ? (position.realizedPnl ?? 0) : position.currentValue
  const amountWon = realizedPnl > 0 ? totalTraded + realizedPnl : 0
  const pnlPercent = Number.isFinite(position.percentRealizedPnl)
    ? (position.percentRealizedPnl ?? 0)
    : totalTraded > 0
      ? (realizedPnl / totalTraded) * 100
      : 0

  return {
    amountWon,
    isWon: realizedPnl > 0,
    pnlPercent,
    realizedPnl,
    totalBought,
    totalTraded,
  }
}

function getPnlValue(position: PublicPosition) {
  return getValue(position) - getTradeValue(position)
}

function getPnlPercent(position: PublicPosition) {
  const trade = getTradeValue(position)
  return trade > 0 ? (getPnlValue(position) / trade) * 100 : 0
}

function parseNumber(value?: number | string | null) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : Number.NaN
  }
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : Number.NaN
  }
  return Number.NaN
}

function normalizePositionPrice(value?: number | null) {
  if (!Number.isFinite(value)) {
    return null
  }

  let normalized = Number(value)
  if (normalized <= 0) {
    return normalized
  }

  while (normalized > 1) {
    normalized /= 100
  }

  return normalized
}

const DEFAULT_SORT_DIRECTION: Record<SortOption, SortDirection> = {
  currentValue: 'desc',
  trade: 'desc',
  pnlPercent: 'desc',
  pnlValue: 'desc',
  shares: 'desc',
  alpha: 'asc',
  endingSoon: 'asc',
  payout: 'desc',
  latestPrice: 'desc',
  avgCost: 'desc',
}

export function getDefaultSortDirection(sortBy: SortOption): SortDirection {
  return DEFAULT_SORT_DIRECTION[sortBy]
}

export function resolvePositionsSortParams(sortBy: SortOption, sortDirection?: SortDirection) {
  const resolvedDirection = (sortDirection ?? DEFAULT_SORT_DIRECTION[sortBy]) === 'asc' ? 'ASC' : 'DESC'
  switch (sortBy) {
    case 'alpha':
      return { sortBy: 'TITLE', sortDirection: resolvedDirection }
    case 'endingSoon':
      return { sortBy: 'RESOLVING', sortDirection: resolvedDirection }
    case 'shares':
      return { sortBy: 'TOKENS', sortDirection: resolvedDirection }
    case 'trade':
      return { sortBy: 'INITIAL', sortDirection: resolvedDirection }
    case 'pnlPercent':
      return { sortBy: 'PERCENTPNL', sortDirection: resolvedDirection }
    case 'pnlValue':
      return { sortBy: 'CASHPNL', sortDirection: resolvedDirection }
    case 'latestPrice':
      return { sortBy: 'PRICE', sortDirection: resolvedDirection }
    case 'avgCost':
      return { sortBy: 'AVGPRICE', sortDirection: resolvedDirection }
    case 'payout':
      return { sortBy: 'TOKENS', sortDirection: resolvedDirection }
    case 'currentValue':
    default:
      return { sortBy: 'CURRENT', sortDirection: resolvedDirection }
  }
}

export function isClientOnlySort(sortBy: SortOption) {
  return sortBy === 'currentValue' || sortBy === 'latestPrice'
}

export function resolvePositionsSearchParams(searchQuery: string) {
  const trimmed = searchQuery.trim()
  if (!trimmed) {
    return {}
  }

  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  const isConditionList = parts.length > 0 && parts.every((part) => /^0x[a-fA-F0-9]{64}$/.test(part))

  if (isConditionList) {
    return { market: parts.join(',') }
  }

  return { title: trimmed.slice(0, 100) }
}

export function matchesPositionsSearchQuery(position: PublicPosition, searchQuery: string) {
  const trimmed = searchQuery.trim().toLowerCase()
  if (!trimmed) {
    return true
  }

  const marketTitle = position.title?.toLowerCase() ?? ''
  const outcomeText = position.outcome?.toLowerCase() ?? ''
  const eventSlug = position.eventSlug?.toLowerCase() ?? ''
  const slug = position.slug?.toLowerCase() ?? ''
  const conditionId = position.conditionId?.toLowerCase() ?? ''

  return (
    marketTitle.includes(trimmed) ||
    outcomeText.includes(trimmed) ||
    eventSlug.includes(trimmed) ||
    slug.includes(trimmed) ||
    conditionId.includes(trimmed)
  )
}

export function mapDataApiPosition(position: DataApiPosition, status: MarketStatusFilter): PublicPosition {
  const slug = position.slug || position.conditionId || 'unknown-market'
  const eventSlug = position.eventSlug || slug
  const timestampMs = typeof position.timestamp === 'number' ? position.timestamp * 1000 : Date.now()
  const sizeValue = parseNumber(position.size)
  const avgPriceValue = normalizePositionPrice(parseNumber(position.avgPrice))
  const currentValueRaw = parseNumber(position.currentValue)
  const initialValueRaw = parseNumber(position.initialValue)
  const totalBoughtRaw = parseNumber(position.totalBought)
  const realizedValueRaw = parseNumber(position.realizedPnl)
  const percentRealizedPnlRaw = parseNumber(position.percentRealizedPnl)
  const curPriceRaw = normalizePositionPrice(parseNumber(position.curPrice))
  const outcomeIndexValue = parseNumber(position.outcomeIndex ?? position.outcome_index)
  const outcomeIndex = Number.isFinite(outcomeIndexValue) ? outcomeIndexValue : undefined

  let derivedCurrentValue = Number.NaN
  if (Number.isFinite(sizeValue) && sizeValue > 0) {
    if (typeof curPriceRaw === 'number' && curPriceRaw > 0) {
      derivedCurrentValue = sizeValue * curPriceRaw
    } else if (Number.isFinite(currentValueRaw)) {
      derivedCurrentValue = currentValueRaw
    } else if (typeof avgPriceValue === 'number') {
      derivedCurrentValue = sizeValue * avgPriceValue
    }
  } else if (Number.isFinite(currentValueRaw)) {
    derivedCurrentValue = currentValueRaw
  }

  const currentValue = Number.isFinite(derivedCurrentValue) ? derivedCurrentValue : 0
  const realizedValue = Number.isFinite(realizedValueRaw) ? realizedValueRaw : currentValue
  const normalizedValue = status === 'closed' ? realizedValue : currentValue
  const derivedCurPrice =
    typeof curPriceRaw === 'number'
      ? curPriceRaw
      : Number.isFinite(sizeValue) && sizeValue > 0 && Number.isFinite(currentValue)
        ? currentValue / sizeValue
        : typeof avgPriceValue === 'number'
          ? avgPriceValue
          : Number.NaN

  return {
    id: `${position.conditionId || slug}-${outcomeIndex ?? 0}-${status}`,
    title: position.title || 'Untitled market',
    slug,
    eventSlug,
    icon: position.icon,
    conditionId: position.conditionId,
    asset: position.asset,
    oppositeAsset: position.oppositeAsset,
    avgPrice: typeof avgPriceValue === 'number' ? avgPriceValue : 0,
    currentValue: normalizedValue,
    initialValue: Number.isFinite(initialValueRaw) ? initialValueRaw : undefined,
    totalBought: Number.isFinite(totalBoughtRaw) ? totalBoughtRaw : undefined,
    realizedPnl: Number.isFinite(realizedValueRaw) ? realizedValueRaw : undefined,
    percentRealizedPnl: Number.isFinite(percentRealizedPnlRaw) ? percentRealizedPnlRaw : undefined,
    curPrice: Number.isFinite(derivedCurPrice) ? derivedCurPrice : undefined,
    timestamp: timestampMs,
    status,
    outcome: position.outcome,
    outcomeIndex,
    oppositeOutcome: position.oppositeOutcome,
    mergeable: position.mergeable,
    size: Number.isFinite(sizeValue) ? sizeValue : undefined,
    redeemable: Boolean(position.redeemable),
    isResolved: Boolean(position.isResolved ?? position.is_resolved),
    negativeRisk: Boolean(position.negativeRisk ?? position.negative_risk),
  }
}

function normalizeAsset(value?: string | null) {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed.length > 0 ? trimmed : null
}

function normalizeQueryKeyAddress(value: unknown) {
  const trimmed = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return trimmed.length > 0 ? trimmed : null
}

export function isActiveUserPositionsQueryKeyForAddress(queryKey: readonly unknown[], userAddress?: string | null) {
  const normalizedAddress = normalizeQueryKeyAddress(userAddress)
  if (!normalizedAddress) {
    return false
  }

  if (queryKey[3] === 'active') {
    return normalizeQueryKeyAddress(queryKey[2]) === normalizedAddress
  }

  if (queryKey[2] === 'active') {
    return normalizeQueryKeyAddress(queryKey[1]) === normalizedAddress
  }

  return false
}

export function buildMergeableMarkets(positions: PublicPosition[]): MergeableMarket[] {
  const activePositions = positions.filter(
    (position) => position.status === 'active' && position.conditionId && normalizeAsset(position.asset),
  )

  const grouped = new Map<string, PublicPosition[]>()

  activePositions.forEach((position) => {
    const key = position.conditionId as string
    const existing = grouped.get(key) ?? []
    grouped.set(key, [...existing, position])
  })

  const markets: MergeableMarket[] = []

  grouped.forEach((groupPositions, conditionId) => {
    const assets = new Map<string, { position: PublicPosition; totalSize: number }>()
    const isNegRisk = groupPositions.some((position) => Boolean(position.negativeRisk))

    groupPositions.forEach((position) => {
      const assetKey = normalizeAsset(position.asset)
      if (!assetKey) {
        return
      }

      const existing = assets.get(assetKey)
      const positionSize = Math.max(0, position.size ?? 0)
      const representative = !existing?.position.icon && position.icon ? position : (existing?.position ?? position)

      assets.set(assetKey, {
        position: representative,
        totalSize: (existing?.totalSize ?? 0) + positionSize,
      })
    })

    if (assets.size !== 2) {
      return
    }

    let outcomeAssets: [string, string] | null = null
    for (const { position } of assets.values()) {
      const assetKey = normalizeAsset(position.asset)
      const oppositeKey = normalizeAsset(position.oppositeAsset)
      if (assetKey && oppositeKey && assets.has(oppositeKey)) {
        outcomeAssets = [assetKey, oppositeKey]
        break
      }
    }

    if (!outcomeAssets) {
      const assetKeys = Array.from(assets.keys()).sort()
      if (assetKeys.length === 2) {
        outcomeAssets = [assetKeys[0], assetKeys[1]]
      }
    }

    if (!outcomeAssets) {
      return
    }

    const firstAsset = assets.get(outcomeAssets[0])
    const secondAsset = assets.get(outcomeAssets[1])
    if (!firstAsset || !secondAsset) {
      return
    }

    const mergeableAmount = Math.min(firstAsset.totalSize, secondAsset.totalSize)
    const mergeableCents = Math.floor(mergeableAmount * 100 + 1e-8) / 100

    if (!Number.isFinite(mergeableCents) || mergeableCents <= 0) {
      return
    }

    const sample = firstAsset.position.icon ? firstAsset.position : secondAsset.position

    markets.push({
      conditionId,
      eventSlug: sample.eventSlug || sample.slug,
      title: sample.title,
      icon: sample.icon,
      mergeAmount: mergeableCents,
      outcomeAssets,
      isNegRisk,
    })
  })

  return markets
}

interface MarketMetadataSummary {
  outcomeMap: Record<number, string>
  isNegRisk: boolean
  eventEnableNegRisk: boolean
}

export interface ConditionAvailability {
  lockedShares: ConditionShares
  isNegRisk: boolean
}

export async function fetchMarketMetadataSummary(
  eventSlug: string,
  conditionId: string,
): Promise<MarketMetadataSummary> {
  const response = await fetch(
    `/api/events/${encodeURIComponent(eventSlug)}/market-metadata?conditionId=${encodeURIComponent(conditionId)}`,
  )
  if (!response.ok) {
    throw new Error('Failed to fetch market metadata')
  }

  const market = (await response.json())?.data
  if (
    !market ||
    typeof market.condition_id !== 'string' ||
    market.condition_id.toLowerCase() !== conditionId.toLowerCase() ||
    typeof market.neg_risk !== 'boolean' ||
    typeof market.event_enable_neg_risk !== 'boolean' ||
    !Array.isArray(market.outcomes)
  ) {
    throw new Error('Invalid market metadata')
  }

  const outcomeMap: Record<number, string> = {}
  for (const outcome of market.outcomes) {
    const index = outcome?.outcome_index
    const tokenId = normalizeAsset(outcome?.token_id)
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      !tokenId ||
      outcomeMap[index] !== undefined ||
      Object.values(outcomeMap).includes(tokenId)
    ) {
      throw new Error('Invalid market outcome mapping')
    }
    outcomeMap[index] = tokenId
  }

  return { outcomeMap, isNegRisk: market.neg_risk, eventEnableNegRisk: market.event_enable_neg_risk }
}

export function resolvePositionSellMetadata(position: PublicPosition, metadata: MarketMetadataSummary) {
  const asset = normalizeAsset(position.asset)
  const indexedOutcome = position.outcomeIndex
  const matchedEntry = asset
    ? Object.entries(metadata.outcomeMap).find(([, tokenId]) => tokenId === asset)
    : indexedOutcome == null
      ? undefined
      : Object.entries(metadata.outcomeMap).find(([index]) => Number(index) === indexedOutcome)
  if (!matchedEntry || (indexedOutcome != null && indexedOutcome !== Number(matchedEntry[0]))) {
    throw new Error('Market outcome could not be verified')
  }
  return {
    tokenId: matchedEntry[1],
    outcomeIndex: Number(matchedEntry[0]),
    isNegRisk: metadata.isNegRisk || metadata.eventEnableNegRisk,
  }
}

export async function fetchLockedSharesByCondition(
  markets: MergeableMarket[],
): Promise<Record<string, ConditionAvailability>> {
  const uniqueMarkets = Array.from(
    new Map(
      markets.filter((market) => market.conditionId && market.eventSlug).map((market) => [market.conditionId, market]),
    ).values(),
  )
  const availabilityByCondition: Record<string, ConditionAvailability> = {}
  let nextMarketIndex = 0

  async function fetchConditionAvailability() {
    while (nextMarketIndex < uniqueMarkets.length) {
      const { eventSlug, conditionId, outcomeAssets } = uniqueMarkets[nextMarketIndex++]
      try {
        const { outcomeMap, isNegRisk } = await fetchMarketMetadataSummary(eventSlug, conditionId)
        if (
          outcomeAssets.length !== 2 ||
          outcomeAssets[0] === outcomeAssets[1] ||
          Object.keys(outcomeMap).length !== 2 ||
          !outcomeMap[OUTCOME_INDEX.YES] ||
          !outcomeMap[OUTCOME_INDEX.NO] ||
          !outcomeAssets.every((asset) => Object.values(outcomeMap).includes(asset))
        ) {
          throw new Error('Incomplete outcome asset mapping')
        }
        const lockedShares: ConditionShares = {}
        const seenCursors = new Set<string>()
        let nextCursor = 'MA=='
        while (nextCursor && nextCursor !== 'LTE=') {
          if (seenCursors.has(nextCursor)) {
            throw new Error('Repeated open orders cursor')
          }
          seenCursors.add(nextCursor)
          const params = new URLSearchParams({ next_cursor: nextCursor, conditionId })
          const response = await fetch(`/api/events/${encodeURIComponent(eventSlug)}/open-orders?${params}`, {
            cache: 'no-store',
          })
          if (!response.ok) {
            throw new Error('Failed to fetch open orders')
          }
          const page = await response.json()
          if (!Array.isArray(page?.data) || typeof page.next_cursor !== 'string') {
            throw new Error('Incomplete open orders response')
          }
          for (const order of page.data) {
            if (
              order?.market?.condition_id?.toLowerCase() !== conditionId.toLowerCase() ||
              (order.side !== 'buy' && order.side !== 'sell')
            ) {
              throw new Error('Invalid open order')
            }
            if (order.side !== 'sell') {
              continue
            }
            const total = order.maker_amount
            const filled = order.size_matched
            const asset = outcomeMap[order.outcome?.index]
            if (
              !Number.isSafeInteger(total) ||
              total <= 0 ||
              !Number.isSafeInteger(filled) ||
              filled < 0 ||
              filled > total ||
              !asset
            ) {
              throw new Error('Invalid locked share amount')
            }
            lockedShares[asset] = (lockedShares[asset] ?? 0) + (total - filled) / MICRO_UNIT
          }
          nextCursor = page.next_cursor
        }
        availabilityByCondition[conditionId] = { lockedShares, isNegRisk }
      } catch (error) {
        console.error('Failed to fetch open orders for mergeable lock calculation.', error)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(uniqueMarkets.length, 4) }, () => fetchConditionAvailability()))
  return availabilityByCondition
}

export interface PreparedMerge {
  conditionId: string
  mergeAmount: number
  isNegRisk: boolean
}

export function prepareAvailableMerges(
  markets: MergeableMarket[],
  availabilityByCondition: Record<string, ConditionAvailability>,
  onchainSharesByCondition: Record<string, Record<string, number>>,
): PreparedMerge[] {
  return markets
    .filter(
      (market) =>
        market.mergeAmount > 0 &&
        market.conditionId &&
        Array.isArray(market.outcomeAssets) &&
        market.outcomeAssets.length === 2,
    )
    .map((market) => {
      const conditionId = market.conditionId as string
      const onchainShares = onchainSharesByCondition[conditionId]
      const availability = availabilityByCondition[conditionId]
      if (!onchainShares || !availability) {
        return null
      }

      const [firstOutcome, secondOutcome] = market.outcomeAssets
      const locked = availability.lockedShares
      if (!Number.isFinite(onchainShares[firstOutcome]) || !Number.isFinite(onchainShares[secondOutcome])) {
        return null
      }
      const availableFirst = Math.max(0, onchainShares[firstOutcome] - (locked[firstOutcome] ?? 0))
      const availableSecond = Math.max(0, onchainShares[secondOutcome] - (locked[secondOutcome] ?? 0))
      const safeMergeAmount = Math.min(market.mergeAmount, availableFirst, availableSecond)
      const normalizedMergeAmount = Math.floor(safeMergeAmount * 100 + 1e-8) / 100

      if (!Number.isFinite(normalizedMergeAmount) || normalizedMergeAmount <= 0) {
        return null
      }

      return {
        conditionId,
        mergeAmount: normalizedMergeAmount,
        isNegRisk: availability.isNegRisk,
      }
    })
    .filter((entry): entry is PreparedMerge => Boolean(entry))
}

export async function fetchOnchainSharesByCondition(
  markets: MergeableMarket[],
  ownerAddress: `0x${string}`,
  rpcUrls: ViemRpcUrls = defaultViemRpcUrls,
): Promise<Record<string, Record<string, number>>> {
  const descriptors = markets.flatMap((market) => {
    if (!market.conditionId || !Array.isArray(market.outcomeAssets) || market.outcomeAssets.length !== 2) {
      return []
    }

    return market.outcomeAssets.map((asset) => ({
      conditionId: market.conditionId!,
      asset,
    }))
  })

  if (descriptors.length === 0) {
    return {}
  }

  const balances = (await getPublicClient(rpcUrls).readContract({
    address: CONDITIONAL_TOKENS_CONTRACT,
    abi: erc1155Abi,
    functionName: 'balanceOfBatch',
    args: [descriptors.map(() => ownerAddress), descriptors.map((descriptor) => BigInt(descriptor.asset))],
  })) as bigint[]

  return descriptors.reduce<Record<string, Record<string, number>>>((acc, descriptor, index) => {
    const balance = balances[index]
    if (typeof balance === 'bigint') {
      acc[descriptor.conditionId] ??= {}
      acc[descriptor.conditionId][descriptor.asset] = normalizeSharesFromBalance(balance)
    }
    return acc
  }, {})
}

export function sortPositions(
  positions: PublicPosition[],
  sortBy: SortOption,
  sortDirection: SortDirection = DEFAULT_SORT_DIRECTION[sortBy],
) {
  const list = [...positions]
  const multiplier = sortDirection === 'asc' ? 1 : -1

  list.sort((a, b) => {
    let result = 0
    switch (sortBy) {
      case 'currentValue':
        result =
          a.status === 'closed' && b.status === 'closed'
            ? getClosedPositionMetrics(a).amountWon - getClosedPositionMetrics(b).amountWon
            : getValue(a) - getValue(b)
        break
      case 'trade':
        result = getTradeValue(a) - getTradeValue(b)
        break
      case 'pnlPercent':
        result =
          a.status === 'closed' && b.status === 'closed'
            ? getClosedPositionMetrics(a).pnlPercent - getClosedPositionMetrics(b).pnlPercent
            : getPnlPercent(a) - getPnlPercent(b)
        break
      case 'pnlValue':
        result =
          a.status === 'closed' && b.status === 'closed'
            ? getClosedPositionMetrics(a).realizedPnl - getClosedPositionMetrics(b).realizedPnl
            : getPnlValue(a) - getPnlValue(b)
        break
      case 'shares':
        result = (a.size ?? 0) - (b.size ?? 0)
        break
      case 'alpha':
        result = a.title.localeCompare(b.title)
        break
      case 'endingSoon':
        result = (a.timestamp ?? 0) - (b.timestamp ?? 0)
        break
      case 'payout':
        result = (a.size ?? 0) - (b.size ?? 0)
        break
      case 'latestPrice':
        result = getLatestPrice(a) - getLatestPrice(b)
        break
      case 'avgCost':
        result = (a.avgPrice ?? 0) - (b.avgPrice ?? 0)
        break
      default:
        result = 0
        break
    }

    return result * multiplier
  })

  return list
}

export function calculatePositionsTotals(positions: PublicPosition[]): PositionsTotals {
  const trade = positions.reduce((sum, position) => {
    const tradeValue = getTradeValue(position)
    return sum + tradeValue
  }, 0)
  const value = positions.reduce((sum, position) => sum + getValue(position), 0)
  const toWin = positions.reduce((sum, position) => sum + (position.size ?? 0), 0)
  const diff = value - trade
  const pct = trade > 0 ? (diff / trade) * 100 : 0
  return { trade, value, diff, pct, toWin }
}
