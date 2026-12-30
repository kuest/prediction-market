import { describe, expect, it, spyOn } from 'bun:test'

import type { MergeableMarket } from '@/app/[locale]/(platform)/profile/_components/MergePositionsDialog'

import {
  fetchLockedSharesByCondition,
  fetchMarketMetadataSummary,
  getClosedPositionMetrics,
  isActiveUserPositionsQueryKeyForAddress,
  mapDataApiPosition,
  prepareAvailableMerges,
  resolvePositionSellMetadata,
  sortPositions,
} from '@/app/[locale]/(platform)/profile/_utils/PublicPositionsUtils'

describe('publicPositionsUtils', () => {
  it('matches the current public positions query key shape', () => {
    expect(
      isActiveUserPositionsQueryKeyForAddress(
        ['user-positions', 'https://data-api.kuest.com', '0xAbC', 'active', 'All', '', 'currentValue', 'desc'],
        '0xabc',
      ),
    ).toBe(true)
  })

  it('keeps compatibility with the legacy public positions query key shape', () => {
    expect(isActiveUserPositionsQueryKeyForAddress(['user-positions', '0xAbC', 'active'], '0xabc')).toBe(true)
  })

  it('does not match closed positions or another address', () => {
    expect(
      isActiveUserPositionsQueryKeyForAddress(
        ['user-positions', 'https://data-api.kuest.com', '0xAbC', 'closed'],
        '0xabc',
      ),
    ).toBe(false)
    expect(
      isActiveUserPositionsQueryKeyForAddress(
        ['user-positions', 'https://data-api.kuest.com', '0xDef', 'active'],
        '0xabc',
      ),
    ).toBe(false)
  })

  it.each(['active', 'closed'] as const)('retains the Data API icon on %s positions', (status) => {
    const icon = 'https://assets.kuest.com/' + 'A'.repeat(43)
    const position = mapDataApiPosition({ conditionId: 'historical-market', icon }, status)

    expect(position.icon).toBe(icon)
  })

  it('maps closed-position trading totals and derives amount won and missing P&L percentage', () => {
    const position = mapDataApiPosition(
      {
        conditionId: 'condition',
        title: 'Closed market',
        avgPrice: 0.5,
        initialValue: 6,
        totalBought: 12,
        realizedPnl: 2,
      },
      'closed',
    )

    const metrics = getClosedPositionMetrics(position)

    expect(metrics).toMatchObject({
      amountWon: 8,
      isWon: true,
      realizedPnl: 2,
      totalBought: 12,
      totalTraded: 6,
    })
    expect(metrics.pnlPercent).toBeCloseTo(100 / 3)
  })

  it('derives total traded when initial value is missing without double-normalizing price', () => {
    const position = mapDataApiPosition(
      {
        conditionId: 'condition',
        title: 'Closed market',
        avgPrice: 50,
        totalBought: 12,
        realizedPnl: 2,
      },
      'closed',
    )

    expect(getClosedPositionMetrics(position)).toMatchObject({
      amountWon: 8,
      totalTraded: 6,
    })
  })

  it('falls back to current value when realized P&L is missing', () => {
    const position = mapDataApiPosition(
      {
        conditionId: 'condition',
        title: 'Closed market',
        currentValue: 2,
        initialValue: 6,
      },
      'closed',
    )

    expect(getClosedPositionMetrics(position)).toMatchObject({
      amountWon: 8,
      isWon: true,
      realizedPnl: 2,
    })
  })

  it('returns zero amount won and derives negative P&L percentage for a loss', () => {
    const position = mapDataApiPosition(
      {
        conditionId: 'condition',
        title: 'Closed market',
        initialValue: 6,
        realizedPnl: -6,
      },
      'closed',
    )

    expect(getClosedPositionMetrics(position)).toMatchObject({
      amountWon: 0,
      isWon: false,
      pnlPercent: -100,
      realizedPnl: -6,
    })
  })

  it('sorts closed positions by the displayed amount won', () => {
    const highAmountLowProfit = mapDataApiPosition(
      {
        conditionId: 'high-amount',
        title: 'High amount, low profit',
        initialValue: 100,
        realizedPnl: 1,
      },
      'closed',
    )
    const lowAmountHighProfit = mapDataApiPosition(
      {
        conditionId: 'low-amount',
        title: 'Low amount, high profit',
        initialValue: 1,
        realizedPnl: 10,
      },
      'closed',
    )
    const loss = mapDataApiPosition(
      {
        conditionId: 'loss',
        title: 'Loss',
        initialValue: 200,
        realizedPnl: -1,
      },
      'closed',
    )

    expect(
      sortPositions([lowAmountHighProfit, loss, highAmountLowProfit], 'currentValue', 'desc').map(
        (position) => position.id,
      ),
    ).toEqual([highAmountLowProfit.id, lowAmountHighProfit.id, loss.id])
  })
})

describe('verified position trading availability', () => {
  function market(conditionId: string): MergeableMarket {
    return {
      conditionId,
      eventSlug: 'event',
      title: conditionId,
      mergeAmount: 10,
      outcomeAssets: ['11', '22'],
      isNegRisk: false,
    }
  }

  function metadata(conditionId: string) {
    return {
      data: {
        condition_id: conditionId,
        neg_risk: true,
        event_enable_neg_risk: false,
        outcomes: [
          { outcome_index: 0, token_id: '11' },
          { outcome_index: 1, token_id: '22' },
        ],
      },
    }
  }

  function sellOrder(conditionId: string) {
    return {
      market: { condition_id: conditionId },
      side: 'sell',
      maker_amount: 1_000_000,
      size_matched: 1_000,
      outcome: { index: 0 },
    }
  }

  it('publishes only complete conditions, preserving independent success and micro-unit lock amounts', async () => {
    const failed = ['http', 'loop', 'malformed', 'missing-domain', 'wrong-outcome', 'partial']
    const spy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'https://example.test')
      const condition = url.searchParams.get('conditionId')!
      if (url.pathname.endsWith('market-metadata')) {
        const result = metadata(condition)
        return Response.json(condition === 'missing-domain' ? { data: { ...result.data, neg_risk: null } } : result)
      }
      const cursor = url.searchParams.get('next_cursor')
      if (condition === 'http') {
        return new Response(null, { status: 503 })
      }
      if (condition === 'malformed') {
        return Response.json({ data: [] })
      }
      if (condition === 'wrong-outcome') {
        return Response.json({ data: [{ ...sellOrder(condition), outcome: { index: 2 } }], next_cursor: 'LTE=' })
      }
      if (condition === 'partial' && cursor === 'next') {
        return new Response(null, { status: 503 })
      }
      return Response.json({
        data: cursor === 'MA==' ? [sellOrder(condition)] : [],
        next_cursor: condition === 'loop' || condition === 'partial' || cursor === 'MA==' ? 'next' : 'LTE=',
      })
    })
    const consoleSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const conditions = ['valid', ...failed].map(market)
      const result = await fetchLockedSharesByCondition(conditions)
      expect(result).toEqual({ valid: { lockedShares: { '11': 0.999 }, isNegRisk: true } })
      const balances = Object.fromEntries(conditions.map((item) => [item.conditionId, { '11': 10, '22': 10 }]))
      expect(prepareAvailableMerges(conditions, result, balances)).toEqual([
        { conditionId: 'valid', mergeAmount: 9, isNegRisk: true },
      ])
    } finally {
      consoleSpy.mockRestore()
      spy.mockRestore()
    }
  })

  it('bounds parallel lookups to four conditions and fetches each condition metadata once', async () => {
    let pending = 0
    let peak = 0
    let metadataReads = 0
    const spy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'https://example.test')
      pending++
      peak = Math.max(peak, pending)
      await new Promise((resolve) => setTimeout(resolve, 1))
      pending--
      const condition = url.searchParams.get('conditionId')!
      if (url.pathname.endsWith('market-metadata')) {
        metadataReads++
        return Response.json(metadata(condition))
      }
      return Response.json({ data: [], next_cursor: 'LTE=' })
    })
    try {
      const conditions = Array.from({ length: 9 }, (_, index) => market(String(index)))
      const result = await fetchLockedSharesByCondition([...conditions, conditions[0]])
      expect(Object.keys(result)).toHaveLength(9)
      expect(metadataReads).toBe(9)
      expect(peak).toBe(4)
    } finally {
      spy.mockRestore()
    }
  })

  it('uses the same explicit per-market risk flag for merge and sell, even when event flag differs', async () => {
    const spy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'https://example.test')
      const condition = url.searchParams.get('conditionId')!
      if (url.pathname.endsWith('market-metadata')) {
        const result = metadata(condition)
        return Response.json({
          data: { ...result.data, neg_risk: condition === 'negative', event_enable_neg_risk: condition !== 'negative' },
        })
      }
      return Response.json({ data: [], next_cursor: 'LTE=' })
    })
    try {
      const conditions = [market('regular'), market('negative')]
      const availability = await fetchLockedSharesByCondition(conditions)
      for (const { conditionId } of conditions) {
        const position = mapDataApiPosition({ conditionId, asset: '11', outcomeIndex: 0 }, 'active')
        const verifiedMetadata = await fetchMarketMetadataSummary('event', conditionId)
        expect(availability[conditionId].isNegRisk).toBe(conditionId === 'negative')
        expect(resolvePositionSellMetadata(position, verifiedMetadata).isNegRisk).toBe(
          availability[conditionId].isNegRisk,
        )
      }
    } finally {
      spy.mockRestore()
    }
  })

  it('requires market identity and explicit risk flags, verifying the sell token and outcome index', async () => {
    const spy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(metadata('condition')))
    try {
      const position = mapDataApiPosition({ conditionId: 'condition', asset: '22', outcomeIndex: 1 }, 'active')
      const verified = await fetchMarketMetadataSummary('event', 'condition')
      expect(resolvePositionSellMetadata(position, verified)).toEqual({
        tokenId: '22',
        outcomeIndex: 1,
        isNegRisk: true,
      })
      expect(resolvePositionSellMetadata({ ...position, outcomeIndex: undefined }, verified)).toMatchObject({
        outcomeIndex: 1,
      })
      expect(() => resolvePositionSellMetadata({ ...position, outcomeIndex: 0 }, verified)).toThrow()
      expect(() => resolvePositionSellMetadata({ ...position, asset: 'wrong' }, verified)).toThrow()
      await expect(fetchMarketMetadataSummary('event', 'wrong-condition')).rejects.toThrow()
      spy.mockImplementation(async () => new Response(null, { status: 503 }))
      await expect(fetchMarketMetadataSummary('event', 'condition')).rejects.toThrow()
    } finally {
      spy.mockRestore()
    }
  })
})
