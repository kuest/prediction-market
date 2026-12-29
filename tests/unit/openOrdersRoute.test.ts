import { afterEach, beforeEach, describe, expect, it, jest, mock } from 'bun:test'

import { AuthenticationUnavailableError } from '@/lib/auth-unavailable-error'
import { EVENT_NOT_FOUND } from '@/lib/event-page-cache'

import { hoisted, stubEnv, stubGlobal, unstubAllEnvs, unstubAllGlobals } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  buildClobHmacSignature: mock(() => 'sig'),
  fetch: mock(),
  findMany: mock(),
  findOutcome: mock(),
  getCurrentUser: mock(),
  getEventMarketMetadata: mock(),
  getPublicAssetUrl: mock((path: string) => `https://assets.test/${path}`),
  getUserTradingAuthSecrets: mock(),
  runQuery: mock(async (callback: () => Promise<unknown>) => await callback()),
}))

void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: {
    getEventMarketMetadata: mocks.getEventMarketMetadata,
  },
}))

void mock.module('@/lib/db/queries/user', () => ({
  UserRepository: {
    getCurrentUser: mocks.getCurrentUser,
  },
}))

void mock.module('@/lib/db/utils/run-query', () => ({
  runQuery: mocks.runQuery,
}))

void mock.module('@/lib/drizzle', () => ({
  db: {
    query: {
      outcomes: { findFirst: mocks.findOutcome },
      markets: {
        findMany: mocks.findMany,
      },
    },
  },
}))

void mock.module('@/lib/hmac', () => ({
  buildClobHmacSignature: mocks.buildClobHmacSignature,
}))

void mock.module('@/lib/storage', () => ({
  getPublicAssetUrl: mocks.getPublicAssetUrl,
}))

void mock.module('@/lib/trading-auth/server', () => ({
  getUserTradingAuthSecrets: mocks.getUserTradingAuthSecrets,
}))

function address(lastByte: string) {
  return `0x${'0'.repeat(40 - lastByte.length)}${lastByte}` as const
}

describe('open orders routes', () => {
  beforeEach(() => {
    stubEnv('CLOB_URL', 'https://clob.local')
    stubGlobal('fetch', mocks.fetch)

    mocks.buildClobHmacSignature.mockReset()
    mocks.buildClobHmacSignature.mockReturnValue('sig')
    mocks.fetch.mockReset()
    mocks.findMany.mockReset()
    mocks.findOutcome.mockReset()
    mocks.getCurrentUser.mockReset()
    mocks.getEventMarketMetadata.mockReset()
    mocks.getPublicAssetUrl.mockReset()
    mocks.getPublicAssetUrl.mockImplementation((path: string) => `https://assets.test/${path}`)
    mocks.getUserTradingAuthSecrets.mockReset()
    mocks.runQuery.mockClear()
  })

  afterEach(() => {
    unstubAllEnvs()
    unstubAllGlobals()
    jest.restoreAllMocks()
  })

  it('normalizes portfolio open orders and keeps GTD intact', async () => {
    const userAddress = address('01')
    const depositWallet = address('02')

    mocks.getCurrentUser.mockResolvedValueOnce({
      id: 'user-1',
      address: userAddress,
      deposit_wallet_address: depositWallet,
    })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({
      clob: {
        key: 'api-key',
        secret: 'secret',
        passphrase: 'passphrase',
      },
    })
    mocks.findMany.mockResolvedValueOnce([
      {
        condition_id: 'cond-1',
        title: 'Market title',
        slug: 'market-slug',
        icon_url: '',
        event: {
          slug: 'event-slug',
          title: 'Event title',
          icon_url: 'event-icon.png',
        },
        condition: {
          id: 'cond-1',
          outcomes: [
            {
              token_id: 'token-1',
              outcome_text: 'Yes',
              outcome_index: 0,
            },
          ],
        },
        is_active: true,
        is_resolved: false,
      },
    ])
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          id: 'order-1',
          status: 'live',
          market: 'cond-1',
          original_size: '12.5',
          outcome: 'token-1',
          maker_address: depositWallet,
          price: '0.7',
          side: 'BUY',
          size_matched: '3',
          asset_id: 'token-1',
          expiration: '0',
          order_type: 'GTD',
          created_at: '2026-05-23T00:00:00.000Z',
        },
      ],
    })

    const { GET } = await import('@/app/api/open-orders/route')
    const response = await GET(new Request('https://example.com/api/open-orders?market=cond-1&next_cursor=cursor-1'))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      data: [
        {
          id: 'order-1',
          side: 'buy',
          type: 'GTD',
          status: 'live',
          price: 0.7,
          maker_amount: 8_750_000,
          taker_amount: 12_500_000,
          size_matched: 3_000_000,
          created_at: '2026-05-23T00:00:00.000Z',
          expiration: 0,
          outcome: {
            index: 0,
            text: 'Yes',
          },
          market: {
            condition_id: 'cond-1',
            title: 'Market title',
            slug: 'market-slug',
            icon_url: 'https://assets.test/event-icon.png',
            event_slug: 'event-slug',
            event_title: 'Event title',
            is_active: true,
            is_resolved: false,
          },
        },
      ],
      next_cursor: '',
    })

    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://clob.local/data/orders?market=cond-1&next_cursor=cursor-1',
      expect.objectContaining({
        method: 'GET',
      }),
    )
  })

  it.each(['123', '123:0'])('resolves the real condition for a portfolio asset-only filter: %s', async (assetId) => {
    mocks.getCurrentUser.mockResolvedValueOnce({ id: 'user-1', address: address('01') })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({
      clob: { key: 'api-key', secret: 'secret', passphrase: 'passphrase' },
    })
    mocks.findOutcome.mockResolvedValueOnce({ condition_id: 'cond-1' })
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ data: [], next_cursor: 'LTE=' }) })
    const { GET } = await import('@/app/api/open-orders/route')
    const response = await GET(
      new Request(`https://example.com/api/open-orders?asset_id=${assetId}&next_cursor=cursor-1`),
    )
    expect(response.status).toBe(200)
    expect(mocks.findOutcome).toHaveBeenCalledWith({ where: { token_id: '123' }, columns: { condition_id: true } })
    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://clob.local/data/orders?market=cond-1&asset_id=123&next_cursor=cursor-1',
      expect.objectContaining({
        headers: expect.objectContaining({ KUEST_ADDRESS: address('01'), KUEST_API_KEY: 'api-key' }),
      }),
    )
  })

  it.each([false, true])('normalizes a suffixed asset with a supplied market (invalid=%s)', async (invalid) => {
    mocks.getCurrentUser.mockResolvedValueOnce({ id: 'user-1', address: address('01') })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({
      clob: { key: 'api-key', secret: 'secret', passphrase: 'passphrase' },
    })
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ data: [], next_cursor: 'LTE=' }) })
    const { GET } = await import('@/app/api/open-orders/route')
    const assetId = invalid ? ':0' : '123:0'
    const response = await GET(new Request(`https://example.com/api/open-orders?market=cond-1&asset_id=${assetId}`))
    expect(mocks.findOutcome).not.toHaveBeenCalled()
    if (invalid) {
      expect(response.status).toBe(400)
      expect(mocks.fetch).not.toHaveBeenCalled()
    } else {
      expect(response.status).toBe(200)
      expect(mocks.fetch).toHaveBeenCalledWith(
        'https://clob.local/data/orders?market=cond-1&asset_id=123',
        expect.any(Object),
      )
    }
  })

  it.each(['', '   ', ':0'])('rejects a present asset filter without a token ID: %j', async (assetId) => {
    mocks.getCurrentUser.mockResolvedValueOnce({ id: 'user-1', address: address('01') })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({
      clob: { key: 'api-key', secret: 'secret', passphrase: 'passphrase' },
    })
    const { GET } = await import('@/app/api/open-orders/route')
    const response = await GET(
      new Request(`https://example.com/api/open-orders?asset_id=${encodeURIComponent(assetId)}`),
    )
    expect(response.status).toBe(400)
    expect(mocks.findOutcome).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('rejects an unresolved asset without broadening the authenticated request', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce({ id: 'user-1', address: address('01') })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({
      clob: { key: 'api-key', secret: 'secret', passphrase: 'passphrase' },
    })
    mocks.findOutcome.mockResolvedValueOnce(undefined)
    const { GET } = await import('@/app/api/open-orders/route')
    const response = await GET(new Request('https://example.com/api/open-orders?asset_id=123'))
    expect(response.status).toBe(400)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each(['', '?market=cond-1&asset_id=123'])(
    'does not look up metadata for supplied or unfiltered markets: %s',
    async (query) => {
      mocks.getCurrentUser.mockResolvedValueOnce({ id: 'user-1', address: address('01') })
      mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({
        clob: { key: 'api-key', secret: 'secret', passphrase: 'passphrase' },
      })
      mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ data: [], next_cursor: 'LTE=' }) })
      const { GET } = await import('@/app/api/open-orders/route')
      const response = await GET(new Request(`https://example.com/api/open-orders${query}`))
      expect(response.status).toBe(200)
      expect(mocks.findOutcome).not.toHaveBeenCalled()
    },
  )

  it('normalizes event open orders and keeps GTD intact', async () => {
    const userAddress = address('03')
    const depositWallet = address('04')

    mocks.getCurrentUser.mockResolvedValueOnce({
      id: 'user-2',
      address: userAddress,
      deposit_wallet_address: depositWallet,
    })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({
      clob: {
        key: 'api-key',
        secret: 'secret',
        passphrase: 'passphrase',
      },
    })
    mocks.getEventMarketMetadata.mockResolvedValueOnce({
      data: [
        {
          condition_id: 'cond-2',
          title: 'Event market',
          slug: 'event-market-slug',
          is_active: true,
          is_resolved: false,
          outcomes: [
            {
              token_id: 'token-2',
              outcome_text: 'No',
              outcome_index: 1,
            },
          ],
        },
      ],
      error: null,
    })
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          id: 'order-2',
          status: 'live',
          market: 'cond-2',
          original_size: '8',
          outcome: 'token-2',
          maker_address: depositWallet,
          price: '0.25',
          side: 'SELL',
          size_matched: '2',
          asset_id: 'token-2',
          expiration: '0',
          order_type: 'GTD',
          created_at: '2026-05-23T00:00:00.000Z',
        },
      ],
    })

    const { GET } = await import('@/app/api/events/[slug]/open-orders/route')
    const response = await GET(
      new Request('https://example.com/api/events/event-slug/open-orders?conditionId=cond-2&next_cursor=cursor-2'),
      { params: Promise.resolve({ slug: 'event-slug' }) },
    )

    expect(response.status).toBe(200)
    expect(mocks.getEventMarketMetadata).toHaveBeenCalledWith('event-slug', 'cond-2')
    await expect(response.json()).resolves.toEqual({
      data: [
        {
          id: 'order-2',
          side: 'sell',
          type: 'GTD',
          status: 'live',
          price: 0.25,
          maker_amount: 8_000_000,
          taker_amount: 2_000_000,
          size_matched: 2_000_000,
          created_at: '2026-05-23T00:00:00.000Z',
          expiration: 0,
          outcome: {
            index: 1,
            text: 'No',
          },
          market: {
            condition_id: 'cond-2',
            title: 'Event market',
            slug: 'event-market-slug',
            is_active: true,
            is_resolved: false,
          },
        },
      ],
      next_cursor: '',
    })

    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://clob.local/data/orders?market=cond-2&next_cursor=cursor-2',
      expect.objectContaining({
        method: 'GET',
      }),
    )
  })

  function authenticatedUser() {
    mocks.getCurrentUser.mockResolvedValueOnce({ id: 'user-1', address: address('01') })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({
      clob: { key: 'api-key', secret: 'secret', passphrase: 'passphrase' },
    })
  }

  const knownMarket = {
    condition_id: 'cond-1',
    title: 'Market',
    slug: 'market',
    is_active: true,
    is_resolved: false,
    outcomes: [{ token_id: 'token-1', outcome_text: 'Yes', outcome_index: 0 }],
  }
  const order = {
    id: 'id-1',
    market: 'cond-1',
    side: 'SELL',
    asset_id: 'token-1',
    original_size: '2',
    size_matched: '1',
    price: '0.5',
    created_at: '2026-05-23T00:00:00.000Z',
  }

  async function eventOrders(query = '') {
    const { GET } = await import('@/app/api/events/[slug]/open-orders/route')
    return GET(new Request(`https://example.com/api/events/event-slug/open-orders${query}`), {
      params: Promise.resolve({ slug: 'event-slug' }),
    })
  }

  async function portfolioOrders(query = '') {
    const { GET } = await import('@/app/api/open-orders/route')
    return GET(new Request(`https://example.com/api/open-orders${query}`))
  }

  it.each([eventOrders, portfolioOrders])(
    'distinguishes missing session from auth database failure',
    async (request) => {
      mocks.getCurrentUser.mockResolvedValueOnce(null)
      expect((await request()).status).toBe(401)
      mocks.getCurrentUser.mockRejectedValueOnce(new AuthenticationUnavailableError())
      expect((await request()).status).toBe(503)
      expect(mocks.getCurrentUser).toHaveBeenCalledWith({ minimal: true, throwOnError: true })
      expect(mocks.fetch).not.toHaveBeenCalled()
    },
  )

  it('returns 503 for event metadata read failure without making a CLOB request', async () => {
    authenticatedUser()
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: null, error: 'temporary error' })
    expect((await eventOrders('?conditionId=cond-1')).status).toBe(503)
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(mocks.getEventMarketMetadata).toHaveBeenCalledWith('event-slug', 'cond-1')
  })

  it.each([
    { data: null, error: EVENT_NOT_FOUND },
    { data: [], error: null },
  ])('returns 404 for confirmed absent condition or event without making a CLOB request', async (result) => {
    authenticatedUser()
    mocks.getEventMarketMetadata.mockResolvedValueOnce(result)
    expect((await eventOrders('?conditionId=cond-1')).status).toBe(404)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('hydrates only current-page market IDs and preserves event scope and pagination', async () => {
    authenticatedUser()
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [order, { ...order, id: 'outside', market: 'cond-other' }], next_cursor: 'MTAw' }),
    })
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: [knownMarket], error: null })
    const response = await eventOrders('?next_cursor=MA==')
    expect(response.status).toBe(200)
    expect(mocks.getEventMarketMetadata).toHaveBeenCalledWith('event-slug', ['cond-1', 'cond-other'])
    expect(mocks.getEventMarketMetadata).toHaveBeenCalledTimes(1)
    const payload = await response.json()
    expect(payload.next_cursor).toBe('MTAw')
    expect(payload.data.map((item: { id: string }) => item.id)).toEqual(['id-1'])
  })

  it('preserves an empty page cursor and validates event existence without market hydration', async () => {
    authenticatedUser()
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ data: [], next_cursor: 'LTE=' }) })
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: [], error: null })
    const response = await eventOrders()
    expect(response.status).toBe(200)
    expect(mocks.getEventMarketMetadata).toHaveBeenCalledWith('event-slug', [])
    await expect(response.json()).resolves.toEqual({ data: [], next_cursor: 'LTE=' })
  })

  it('does not turn a portfolio metadata database failure into empty orders', async () => {
    authenticatedUser()
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => [order] })
    mocks.runQuery.mockResolvedValueOnce({ data: null, error: 'temporary error' })
    expect((await portfolioOrders()).status).toBe(503)
  })

  it('keeps genuine white-label absent markets filtered without losing cursor', async () => {
    authenticatedUser()
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ data: [order], next_cursor: 'MTAw' }) })
    mocks.findMany.mockResolvedValueOnce([])
    const response = await portfolioOrders()
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ data: [], next_cursor: 'MTAw' })
  })

  it.each([
    null,
    {},
    { data: [] },
    { data: null, next_cursor: 'LTE=' },
    { data: [], next_cursor: 1 },
    { data: [{ ...order, original_size: 'not a number' }], next_cursor: 'LTE=' },
  ])('rejects malformed CLOB responses instead of treating them as empty orders', async (payload) => {
    authenticatedUser()
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => payload })
    expect((await portfolioOrders()).status).toBe(502)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('rejects CLOB response for wrong explicitly scoped condition', async () => {
    authenticatedUser()
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: [knownMarket], error: null })
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => [{ ...order, market: 'outside' }] })
    expect((await eventOrders('?conditionId=cond-1')).status).toBe(502)
  })

  it('rejects unknown token or token from another condition rather than assuming Yes', async () => {
    authenticatedUser()
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: [knownMarket], error: null })
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => [{ ...order, asset_id: 'unknown' }] })
    expect((await eventOrders('?conditionId=cond-1')).status).toBe(503)
  })

  it('public market metadata request filters condition and distinguishes missing event from DB failure', async () => {
    const { GET } = await import('@/app/api/events/[slug]/market-metadata/route')
    const request = new Request('https://example.com/api/events/event-slug/market-metadata?conditionId=COND-1')
    const params = { params: Promise.resolve({ slug: 'event-slug' }) }
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: [knownMarket], error: null })
    expect((await GET(request, params)).status).toBe(200)
    expect(mocks.getEventMarketMetadata).toHaveBeenCalledWith('event-slug', 'COND-1')
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: [], error: null })
    expect((await GET(request, params)).status).toBe(404)
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: null, error: EVENT_NOT_FOUND })
    expect((await GET(request, params)).status).toBe(404)
    mocks.getEventMarketMetadata.mockResolvedValueOnce({ data: null, error: 'Temporary error' })
    expect((await GET(request, params)).status).toBe(503)
  })

  it('preserves mixed-case requested ID and uses the actual market ID for the scoped CLOB request', async () => {
    authenticatedUser()
    mocks.getEventMarketMetadata.mockResolvedValueOnce({
      data: [{ ...knownMarket, condition_id: 'Cond-1' }],
      error: null,
    })
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => [{ ...order, created_at: 1780000000, market: 'COND-1' }],
    })
    const response = await eventOrders('?conditionId=COND-1')
    expect(response.status).toBe(200)
    expect(mocks.getEventMarketMetadata).toHaveBeenCalledWith('event-slug', 'COND-1')
    expect(mocks.fetch).toHaveBeenCalledWith('https://clob.local/data/orders?market=Cond-1', expect.any(Object))
    const payload = await response.json()
    expect(payload.data[0].created_at).toBe(new Date(1780000000 * 1000).toISOString())
  })

  it.each([null, undefined, 'NaN', -0.01, 1.1])('rejects missing or invalid CLOB price: %s', async (price) => {
    authenticatedUser()
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => [{ ...order, price }] })
    expect((await portfolioOrders()).status).toBe(502)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it.each([NaN, Infinity, 1e20])('rejects invalid numeric CLOB timestamp: %s', async (createdAt) => {
    authenticatedUser()
    mocks.fetch.mockResolvedValueOnce({ ok: true, json: async () => [{ ...order, created_at: createdAt }] })
    expect((await portfolioOrders()).status).toBe(502)
  })
})
