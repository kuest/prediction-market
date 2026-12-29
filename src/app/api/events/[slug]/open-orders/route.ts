import { unstable_rethrow } from 'next/navigation'
import { NextResponse } from 'next/server'

import type { OpenOrderOutcomeMeta } from '@/lib/clob-open-orders'
import type { ClobOrderType, UserOpenOrder } from '@/types'

import { AuthenticationUnavailableError } from '@/lib/auth-unavailable-error'
import {
  ClobOpenOrdersUnavailableError,
  mapClobOpenOrder,
  normalizeClobId,
  normalizeClobOpenOrdersResponse,
  OpenOrderMetadataUnavailableError,
} from '@/lib/clob-open-orders'
import { DEFAULT_ERROR_MESSAGE } from '@/lib/constants'
import { EventRepository } from '@/lib/db/queries/event'
import { UserRepository } from '@/lib/db/queries/user'
import { logDatabaseQueryError } from '@/lib/db/utils/query-error'
import { EVENT_NOT_FOUND } from '@/lib/event-page-cache'
import { buildClobHmacSignature } from '@/lib/hmac'
import { resolvePublicRuntimeEnv } from '@/lib/public-runtime-config.shared'
import { TRADING_AUTH_REQUIRED_ERROR } from '@/lib/trading-auth/errors'
import { getUserTradingAuthSecrets } from '@/lib/trading-auth/server'

interface ClobOpenOrder {
  id: string
  status: string
  market: string
  original_size: string
  outcome?: string
  maker_address: string
  owner?: string
  order_type?: ClobOrderType
  price?: string
  side: 'BUY' | 'SELL'
  size_matched: string
  asset_id: string
  expiration?: string
  created_at: string | number
  updated_at: string
}

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const startedAt = performance.now()
  try {
    const user = await UserRepository.getCurrentUser({ minimal: true, throwOnError: true })
    const { slug } = await params

    if (!slug) {
      return NextResponse.json({ error: 'Event slug is required.' }, { status: 422 })
    }

    if (!user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    }

    const { clobUrl } = resolvePublicRuntimeEnv(process.env)

    const tradingAuth = await getUserTradingAuthSecrets(user.id)
    if (!tradingAuth?.clob) {
      return NextResponse.json({ error: TRADING_AUTH_REQUIRED_ERROR }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const conditionIdParam = searchParams.get('conditionId')
    const nextCursor = searchParams.get('next_cursor')?.trim() || undefined
    const conditionId = conditionIdParam?.trim() || undefined
    if (conditionIdParam !== null && !conditionId) {
      return NextResponse.json({ error: 'Missing conditionId.' }, { status: 400 })
    }

    const scopedMetadata = conditionId ? await EventRepository.getEventMarketMetadata(slug, conditionId) : null
    if (
      scopedMetadata?.error === EVENT_NOT_FOUND ||
      (scopedMetadata && !scopedMetadata.error && scopedMetadata.data?.length === 0)
    ) {
      return NextResponse.json({ error: 'Market or event not found.' }, { status: 404 })
    }
    if (scopedMetadata && (scopedMetadata.error || !scopedMetadata.data)) {
      return NextResponse.json({ error: DEFAULT_ERROR_MESSAGE }, { status: 503 })
    }

    const normalizedConditionId = normalizeClobId(conditionId)
    const scopedMarket = scopedMetadata?.data?.find(
      (market) => normalizeClobId(market.condition_id) === normalizedConditionId,
    )
    if (scopedMetadata && !scopedMarket) {
      return NextResponse.json({ error: 'Market not found.' }, { status: 404 })
    }

    const { data: clobOrders, next_cursor } = await fetchClobOpenOrders({
      clobUrl,
      market: scopedMarket?.condition_id ?? conditionId,
      userAddress: user.address,
      auth: tradingAuth.clob,
      nextCursor,
    })
    if (conditionId && clobOrders.some((order) => normalizeClobId(order.market) !== normalizedConditionId)) {
      throw new ClobOpenOrdersUnavailableError('Invalid open orders market.')
    }

    const metadata =
      scopedMetadata ??
      (await EventRepository.getEventMarketMetadata(slug, [...new Set(clobOrders.map((order) => order.market.trim()))]))
    if (metadata.error === EVENT_NOT_FOUND) {
      return NextResponse.json({ error: 'Event not found.' }, { status: 404 })
    }
    if (metadata.error || !metadata.data) {
      return NextResponse.json({ error: DEFAULT_ERROR_MESSAGE }, { status: 503 })
    }

    const { marketMap, outcomeMap } = buildMarketLookups(metadata.data)
    const normalizedOrders = clobOrders
      .map((order) => mapClobOpenOrder(order, marketMap, outcomeMap))
      .filter((order): order is UserOpenOrder => Boolean(order))
    return NextResponse.json({ data: normalizedOrders, next_cursor })
  } catch (error) {
    unstable_rethrow(error)
    if (error instanceof ClobOpenOrdersUnavailableError) {
      return NextResponse.json({ error: DEFAULT_ERROR_MESSAGE }, { status: 502 })
    }
    if (error instanceof AuthenticationUnavailableError) {
      return NextResponse.json({ error: error.message }, { status: 503 })
    }
    if (!(error instanceof OpenOrderMetadataUnavailableError)) {
      logDatabaseQueryError(error, 'event open orders', performance.now() - startedAt)
    }
    return NextResponse.json({ error: DEFAULT_ERROR_MESSAGE }, { status: 503 })
  }
}

function buildMarketLookups(
  markets: Array<{
    condition_id: string
    title: string
    slug: string
    is_active: boolean
    is_resolved: boolean
    outcomes: Array<{
      token_id: string
      outcome_text: string
      outcome_index: number
    }>
  }>,
) {
  const marketMap = new Map<string, UserOpenOrder['market']>()
  const outcomeMap = new Map<string, OpenOrderOutcomeMeta>()

  markets.forEach((market) => {
    const normalizedConditionId = normalizeClobId(market.condition_id)
    if (normalizedConditionId) {
      marketMap.set(normalizedConditionId, {
        condition_id: market.condition_id,
        title: market.title,
        slug: market.slug,
        is_active: market.is_active,
        is_resolved: market.is_resolved,
      })
    }

    market.outcomes.forEach((outcome) => {
      const tokenKey = normalizeClobId(outcome.token_id)
      if (!tokenKey) {
        return
      }
      outcomeMap.set(tokenKey, {
        conditionId: market.condition_id,
        index: outcome.outcome_index,
        text: outcome.outcome_text || '',
      })
    })
  })

  return { marketMap, outcomeMap }
}

async function fetchClobOpenOrders({
  clobUrl,
  market,
  auth,
  userAddress,
  nextCursor,
}: {
  clobUrl: string
  market?: string
  auth: { key: string; secret: string; passphrase: string }
  userAddress: string
  nextCursor?: string
}): Promise<{ data: ClobOpenOrder[]; next_cursor: string }> {
  if (!clobUrl) {
    throw new ClobOpenOrdersUnavailableError('CLOB_URL is not configured.')
  }

  const searchParams = new URLSearchParams()
  if (market) {
    searchParams.set('market', market)
  }
  if (nextCursor) {
    searchParams.set('next_cursor', nextCursor)
  }

  const path = '/data/orders'
  const query = searchParams.toString()
  const pathWithQuery = query ? `${path}?${query}` : path
  const url = `${clobUrl}${pathWithQuery}`
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = buildClobHmacSignature(auth.secret, timestamp, 'GET', path)

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      KUEST_ADDRESS: userAddress,
      KUEST_API_KEY: auth.key,
      KUEST_PASSPHRASE: auth.passphrase,
      KUEST_TIMESTAMP: timestamp.toString(),
      KUEST_SIGNATURE: signature,
    },
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {
    throw new ClobOpenOrdersUnavailableError('Failed to fetch open orders.')
  })

  if (!response.ok) {
    throw new ClobOpenOrdersUnavailableError(`Failed to fetch open orders (status ${response.status})`)
  }

  const result = await response.json().catch(() => null)
  return normalizeClobOpenOrdersResponse(result)
}
