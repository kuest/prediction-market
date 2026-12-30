import { useInfiniteQuery } from '@tanstack/react-query'

import type { PublicPosition } from '@/app/[locale]/(platform)/profile/_components/PublicPositionItem'
import type {
  MarketStatusFilter,
  SortDirection,
  SortOption,
} from '@/app/[locale]/(platform)/profile/_types/PublicPositionsTypes'

import {
  isClientOnlySort,
  mapDataApiPosition,
  resolvePositionsSearchParams,
  resolvePositionsSortParams,
} from '@/app/[locale]/(platform)/profile/_utils/PublicPositionsUtils'
import { usePublicRuntimeConfig } from '@/hooks/usePublicRuntimeConfig'
import { resolveMarketAssetUrl } from '@/lib/image/asset-reference'

const UNRESOLVED_STATUS_TTL_MS = 60_000
const CLOSED_ARTWORK_TTL_MS = 5 * 60_000
const POSITIONS_PAGE_SIZE = 500
const MARKET_STATUS_BATCH_SIZE = 200
const conditionResolutionCache = new Map<string, { isResolved: boolean; checkedAt: number; iconUrl?: string }>()

function normalizeConditionId(value: string | undefined) {
  const trimmed = value?.trim().toLowerCase()
  return trimmed && trimmed.length > 0 ? trimmed : null
}

async function populateConditionResolutionCache(
  conditionIds: string[],
  status: MarketStatusFilter,
  signal?: AbortSignal,
) {
  const now = Date.now()
  const ttl = status === 'closed' ? CLOSED_ARTWORK_TTL_MS : UNRESOLVED_STATUS_TTL_MS
  const pendingConditionIds = Array.from(
    new Set(
      conditionIds.map(normalizeConditionId).filter((value): value is string => {
        if (!value || !/^0x[0-9a-f]{64}$/.test(value)) {
          return false
        }

        const cached = conditionResolutionCache.get(value)
        if (!cached) {
          return true
        }

        if (cached.isResolved && cached.iconUrl) {
          return false
        }

        return now - cached.checkedAt >= ttl
      }),
    ),
  )

  const requests: Promise<void>[] = []
  for (let index = 0; index < pendingConditionIds.length; index += MARKET_STATUS_BATCH_SIZE) {
    requests.push(fetchConditionStatus(pendingConditionIds.slice(index, index + MARKET_STATUS_BATCH_SIZE), signal))
  }
  await Promise.allSettled(requests)
}

async function fetchConditionStatus(conditionIds: string[], signal?: AbortSignal) {
  const response = await fetch('/api/markets/status', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({ conditionIds }),
    signal,
  })

  if (!response.ok) {
    throw new Error('Failed to fetch market resolution status.')
  }

  const payload = await response.json().catch(() => null)
  const rows = Array.isArray(payload?.data)
    ? (payload.data as Array<{ condition_id?: string; is_resolved?: boolean; icon_url?: string }>)
    : []
  rows.forEach((item) => {
    const conditionId = normalizeConditionId(item?.condition_id)
    if (!conditionId) {
      return
    }
    conditionResolutionCache.set(conditionId, {
      isResolved: Boolean(item?.is_resolved),
      checkedAt: Date.now(),
      iconUrl: resolveMarketAssetUrl(item.icon_url) ?? undefined,
    })
  })
}

function shouldIncludeInActivePositions(position: PublicPosition) {
  if (position.redeemable || position.isResolved) {
    return false
  }

  const conditionId = normalizeConditionId(position.conditionId)
  if (!conditionId) {
    return true
  }

  return !conditionResolutionCache.get(conditionId)?.isResolved
}

async function fetchUserPositions({
  dataUrl,
  pageParam,
  userAddress,
  status,
  minAmountFilter,
  sortBy,
  sortDirection,
  searchQuery,
  signal,
}: {
  dataUrl: string
  pageParam: number
  userAddress: string
  status: MarketStatusFilter
  minAmountFilter: string
  sortBy: SortOption
  sortDirection: SortDirection
  searchQuery?: string
  signal?: AbortSignal
}): Promise<PublicPosition[]> {
  const endpoint = status === 'active' ? '/positions' : '/closed-positions'
  const { sortBy: apiSortBy, sortDirection: apiSortDirection } = resolvePositionsSortParams(sortBy, sortDirection)
  const { market, title } = resolvePositionsSearchParams(searchQuery ?? '')
  const shouldApplySort = status === 'active' && !isClientOnlySort(sortBy)
  const params = new URLSearchParams({
    user: userAddress,
    limit: String(POSITIONS_PAGE_SIZE),
    offset: pageParam.toString(),
  })

  if (status === 'active') {
    if (minAmountFilter && minAmountFilter !== 'All') {
      params.set('sizeThreshold', minAmountFilter)
    } else {
      params.set('sizeThreshold', '0.01')
    }
    if (shouldApplySort) {
      params.set('sortBy', apiSortBy)
      params.set('sortDirection', apiSortDirection)
    }
    if (market) {
      params.set('market', market)
    } else if (title) {
      params.set('title', title)
    }
  }

  if (status === 'closed') {
    params.set('sortBy', 'TIMESTAMP')
    params.set('sortDirection', 'DESC')
    params.set('sizeThreshold', '0.01')
    if (market) {
      params.set('market', market)
    } else if (title) {
      params.set('title', title)
    }
  }

  async function requestPositions(requestParams: URLSearchParams) {
    const response = await fetch(`${dataUrl}${endpoint}?${requestParams.toString()}`, { signal })

    if (!response.ok) {
      const errorBody = await response.json().catch(() => null)
      const errorMessage = errorBody?.error || 'Server error occurred. Please try again later.'
      throw new Error(errorMessage)
    }

    const result = await response.json()
    if (!Array.isArray(result)) {
      throw new TypeError('Unexpected response from data service.')
    }

    const mapped = result.map((item) => mapDataApiPosition(item, status))
    await populateConditionResolutionCache(
      mapped.map((position) => position.conditionId ?? ''),
      status,
      signal,
    )
    const positions = status === 'active' ? mapped.filter(shouldIncludeInActivePositions) : mapped
    return positions.map((position) => {
      const conditionId = normalizeConditionId(position.conditionId)
      const localIcon = conditionId ? conditionResolutionCache.get(conditionId)?.iconUrl : undefined
      return localIcon ? { ...position, icon: localIcon } : position
    })
  }

  try {
    return await requestPositions(params)
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : ''
    const shouldRetry =
      (message.includes('sortby') || message.includes('sortdirection') || message.includes('unknown_field')) &&
      (params.has('sortBy') || params.has('sortDirection'))
    if (!shouldRetry) {
      throw error
    }

    const fallbackParams = new URLSearchParams(params.toString())
    fallbackParams.delete('sortBy')
    fallbackParams.delete('sortDirection')
    return requestPositions(fallbackParams)
  }
}

export function usePublicPositionsQuery({
  userAddress,
  status,
  minAmountFilter,
  sortBy,
  sortDirection,
  searchQuery,
}: {
  userAddress: string
  status: MarketStatusFilter
  minAmountFilter: string
  sortBy: SortOption
  sortDirection: SortDirection
  searchQuery: string
}) {
  const { dataUrl } = usePublicRuntimeConfig()

  return useInfiniteQuery<PublicPosition[]>({
    queryKey: ['user-positions', dataUrl, userAddress, status, minAmountFilter, searchQuery, sortBy, sortDirection],
    queryFn: ({ pageParam = 0, signal }) =>
      fetchUserPositions({
        dataUrl,
        pageParam: pageParam as unknown as number,
        userAddress,
        status,
        minAmountFilter,
        sortBy,
        sortDirection,
        searchQuery,
        signal,
      }),
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.length === POSITIONS_PAGE_SIZE) {
        return allPages.reduce((total, page) => total + page.length, 0)
      }
      return undefined
    },
    initialPageParam: 0,
    staleTime: 1000 * 60 * 5,
    gcTime: 1000 * 60 * 10,
    refetchInterval: 60_000,
    enabled: Boolean(userAddress),
  })
}
