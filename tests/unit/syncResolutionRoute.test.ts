import { afterEach, beforeEach, describe, expect, it, jest, mock } from 'bun:test'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

import { cacheTags } from '@/lib/cache-tags'

import { hoisted, stubGlobal, unstubAllGlobals } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  execute: mock(),
  fetch: mock(),
  isCronAuthorized: mock(),
  select: mock(),
  update: mock(),
  revalidateTag: mock(),
  updatePayouts: mock(),
  syncPayouts: mock(),
}))

void mock.module('@/lib/auth-cron', () => ({
  isCronAuthorized: (...args: any[]) => mocks.isCronAuthorized(...args),
}))

void mock.module('@/lib/db/utils/run-query', () => ({
  runQuery: async (callback: () => Promise<unknown>) => await callback(),
}))

void mock.module('@/lib/drizzle', () => ({
  db: {
    execute: (...args: any[]) => mocks.execute(...args),
    select: (...args: any[]) => mocks.select(...args),
    update: (...args: any[]) => mocks.update(...args),
  },
}))

const nextCache = await import('next/cache')
void mock.module('next/cache', () => ({
  ...nextCache,
  revalidateTag: (...args: any[]) => mocks.revalidateTag(...args),
}))
void mock.module('@/lib/resolution-payout-sync', () => ({
  updateOutcomePayoutsFromResolutionPrice: (...args: any[]) => mocks.updatePayouts(...args),
  syncMissingOnChainResolvedPayouts: (...args: any[]) => mocks.syncPayouts(...args),
}))

function makeSelectChain(result: unknown[]) {
  return {
    from: () => ({
      where: () => ({
        limit: async () => result,
      }),
    }),
  }
}

function makeUpdateChain(result: Array<{ id: string }>) {
  return {
    set: () => ({
      where: () => ({
        returning: async () => result,
      }),
    }),
  }
}

describe('sync resolution route', () => {
  beforeEach(() => {
    stubGlobal('fetch', mocks.fetch)

    mocks.execute.mockReset()
    mocks.fetch.mockReset()
    mocks.isCronAuthorized.mockReset()
    mocks.select.mockReset()
    mocks.update.mockReset()
    mocks.revalidateTag.mockReset()
    mocks.updatePayouts.mockReset()
    mocks.syncPayouts.mockReset()
  })

  afterEach(() => {
    unstubAllGlobals()
    jest.restoreAllMocks()
  })

  it('hits the resolution subgraph and exits cleanly when no tracked authors are returned', async () => {
    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.execute
      .mockResolvedValue([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          creator: '0xABCDEF0000000000000000000000000000000001',
        },
      ])
    mocks.select.mockImplementation(() => makeSelectChain([]))
    mocks.update.mockImplementation(() => makeUpdateChain([{ id: 'sync-row' }]))
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          marketResolutions: [],
        },
      }),
    })

    const { GET } = await import('@/app/api/sync/resolution/route')
    const response = await GET(
      new Request('https://example.com/api/sync/resolution', {
        headers: {
          authorization: 'Bearer cron-secret',
        },
      }),
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      success: true,
      fetched: 0,
      processed: 0,
      skipped: 0,
      errors: 0,
      errorDetails: [],
      timeLimitReached: false,
    })

    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://subgraphs-staging.kuest.com/resolution-subgraph',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
      }),
    )

    const requestBody = JSON.parse(String(mocks.fetch.mock.calls[0][1].body))
    expect(requestBody.variables.authors).toEqual(['0xabcdef0000000000000000000000000000000001'])
    expect(mocks.update).toHaveBeenCalledTimes(2)
  })

  const creator = '0xabcdef0000000000000000000000000000000001'
  const resolution = {
    id: 'question-id',
    status: 'resolved',
    flagged: false,
    paused: false,
    wasDisputed: false,
    approved: true,
    lastUpdateTimestamp: '1785758400',
    price: '1000000000000000000',
  }

  function configureResolutionSync() {
    const operations: string[] = []
    let marker: { id: string; payload: { eventIds: string[] } } | null = null
    let cursor: unknown = null
    let condition: Record<string, unknown> = { resolved: false }
    let marketResolved = false
    let status = 'active'
    let resolvedAt: Date | null = null
    let failCursor = false
    let failEventStatus = false
    let page = [resolution]

    mocks.isCronAuthorized.mockReturnValue(true)
    mocks.updatePayouts.mockResolvedValue(false)
    mocks.syncPayouts.mockResolvedValue(false)
    mocks.execute.mockImplementation((statement) => {
      const query = new PgDialect().sqlToQuery(statement)
      if (query.sql.includes('SELECT id, payload FROM public.jobs')) {
        return Promise.resolve(marker ? [marker] : [])
      }
      if (query.sql.includes('SELECT DISTINCT LOWER')) {
        return Promise.resolve([{ creator }])
      }
      if (query.sql.includes('VALUES') && query.params.includes('resolution_event_finalization')) {
        operations.push('stage')
        marker = { id: 'marker', payload: JSON.parse(String(query.params[2])) }
        return Promise.resolve([{ id: 'marker' }])
      }
      if (query.sql.includes('DELETE FROM public.jobs') && query.params.includes('resolution_event_finalization')) {
        operations.push('clear')
        marker = null
      }
      return Promise.resolve([])
    })
    mocks.fetch.mockImplementation(async () => {
      operations.push('fetch')
      return Response.json({ data: { marketResolutions: page } })
    })
    mocks.select.mockImplementation((fields: Record<string, unknown>) => {
      let rows: unknown[] = []
      if ('cursor_id' in fields) {
        rows = cursor ? [cursor] : []
      } else if ('neg_risk_request_id' in fields) {
        rows = [{ condition_id: 'condition-id', event_id: 'event-id', question_id: resolution.id, neg_risk: false }]
      } else if ('resolution_status' in fields) {
        rows = [condition]
      } else if ('resolved_at' in fields) {
        rows = [{ id: 'event-id', slug: 'event-slug', status, resolved_at: resolvedAt }]
      } else if ('is_active' in fields) {
        rows = [{ event_id: 'event-id', is_active: !marketResolved, is_resolved: marketResolved }]
      } else if ('series_slug' in fields) {
        rows = [{ slug: 'event-slug', series_slug: 'series-slug' }]
      }
      function where() {
        return Object.assign(Promise.resolve(rows), { limit: async () => rows })
      }
      return { from: () => ({ where, innerJoin: () => ({ where }) }) }
    })
    mocks.update.mockImplementation((table) => ({
      set: (payload: Record<string, any>) => ({
        where: () => {
          let rows: unknown[] = [{ id: 'row' }]
          if (getTableName(table) === 'conditions') {
            operations.push('condition')
            condition = { ...condition, ...payload }
          } else if (getTableName(table) === 'markets') {
            operations.push('market')
            rows = marketResolved === payload.is_resolved ? [] : [{ condition_id: 'condition-id' }]
            marketResolved = payload.is_resolved
          } else if (getTableName(table) === 'events') {
            operations.push('status')
            if (failEventStatus) {
              throw new Error('status write failed')
            }
            status = payload.status
            resolvedAt = payload.resolved_at
          } else if ('cursor_id' in payload) {
            operations.push('cursor')
            if (failCursor) {
              throw new Error('cursor write failed')
            }
            cursor = payload
          }
          return Object.assign(Promise.resolve(rows), { returning: async () => rows })
        },
      }),
    }))
    mocks.revalidateTag.mockImplementation((tag: string) => operations.push(tag))

    async function run() {
      const { GET } = await import('@/app/api/sync/resolution/route')
      return GET(
        new Request('https://example.com/api/sync/resolution', { headers: { authorization: 'Bearer cron-secret' } }),
      )
    }

    return {
      run,
      operations,
      get marker() {
        return marker
      },
      get cursor() {
        return cursor
      },
      set failCursor(value: boolean) {
        failCursor = value
      },
      set failEventStatus(value: boolean) {
        failEventStatus = value
      },
      set page(value: typeof page) {
        page = value
      },
    }
  }

  it('retains the page marker and cursor on transient payout failure, then recovers before fetching', async () => {
    const sync = configureResolutionSync()
    mocks.updatePayouts.mockRejectedValueOnce(new Error('RPC temporarily unavailable'))
    expect((await sync.run()).status).toBe(500)
    expect(sync.marker?.payload.eventIds).toEqual(['event-id'])
    expect(sync.cursor).toBeNull()
    expect(sync.operations.indexOf('stage')).toBeLessThan(sync.operations.indexOf('condition'))

    sync.operations.length = 0
    const resumed = await sync.run()
    expect(resumed.status).toBe(200)
    expect(sync.operations.indexOf('event:event-slug')).toBeLessThan(sync.operations.indexOf('fetch'))
    expect(sync.operations.lastIndexOf('event:event-slug')).toBeLessThan(sync.operations.indexOf('cursor'))
    expect(sync.operations).toContain(cacheTags.mainTagCounts)
    expect(sync.marker).toBeNull()
    expect(sync.cursor).toMatchObject({ cursor_id: resolution.id })
  })

  it('does not advance the cursor when an event status write fails', async () => {
    const sync = configureResolutionSync()
    sync.failEventStatus = true
    expect((await sync.run()).status).toBe(500)
    expect(sync.cursor).toBeNull()
    expect(sync.marker?.payload.eventIds).toEqual(['event-id'])
    sync.failEventStatus = false
    expect((await sync.run()).status).toBe(200)
    expect(sync.marker).toBeNull()
  })

  it('recovers interrupted invalidation even when the page is now absent', async () => {
    const sync = configureResolutionSync()
    mocks.revalidateTag.mockImplementationOnce(() => {
      throw new Error('cache service interrupted')
    })
    expect((await sync.run()).status).toBe(500)
    expect(sync.marker?.payload.eventIds).toEqual(['event-id'])
    expect(sync.cursor).toBeNull()
    sync.page = []
    sync.operations.length = 0
    expect((await sync.run()).status).toBe(200)
    expect(sync.operations.indexOf('event:event-slug')).toBeLessThan(sync.operations.indexOf('fetch'))
    expect(sync.marker).toBeNull()
  })

  it('treats cursor persistence failure as an error and reinvalidates on replay', async () => {
    const sync = configureResolutionSync()
    sync.failCursor = true
    expect((await sync.run()).status).toBe(500)
    expect(sync.cursor).toBeNull()
    expect(sync.marker).toBeNull()
    sync.failCursor = false
    sync.operations.length = 0
    expect((await sync.run()).status).toBe(200)
    expect(sync.operations.indexOf('event:event-slug')).toBeLessThan(sync.operations.indexOf('cursor'))
    expect(sync.cursor).toMatchObject({ cursor_id: resolution.id })
  })

  it('advances over unknown conditions and definitively malformed statuses', async () => {
    const sync = configureResolutionSync()
    sync.page = [
      { ...resolution, status: 123 as unknown as string },
      { ...resolution, id: 'unknown-id' },
    ]
    const response = await sync.run()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ processed: 0, skipped: 1, errors: 1 })
    expect(sync.cursor).toMatchObject({ cursor_id: 'unknown-id' })
    expect(mocks.updatePayouts).not.toHaveBeenCalled()
  })
})

describe('durable resolution payout reconciliation', () => {
  const conditionId = '0x' + 'a'.repeat(64)

  function setup() {
    let target: { event_id: string; resolution_price: string | null; pending: boolean } | undefined = {
      event_id: 'current-event',
      resolution_price: '1.0000000000',
      pending: true,
    }
    let job:
      | {
          id: string
          dedupe_key: string
          attempts: number
          max_attempts: number
          status: string
          payload: { eventIds: string[] }
        }
      | undefined = {
      id: 'job-id',
      dedupe_key: conditionId,
      attempts: 0,
      max_attempts: 30,
      status: 'pending',
      payload: { eventIds: ['old-event'] },
    }
    const operations: string[] = []
    let retryDelay: number | undefined
    mocks.execute.mockReset()
    mocks.updatePayouts.mockReset()
    mocks.syncPayouts.mockReset()
    mocks.execute.mockImplementation((statement) => {
      const query = new PgDialect().sqlToQuery(statement)
      if (query.sql.includes('INSERT INTO public.jobs')) {
        if (query.sql.includes('RETURNING id')) {
          operations.push('stage-finalization')
          return Promise.resolve([{ id: 'finalization-id' }])
        }
        operations.push('enqueue')
      }
      if (query.sql.includes('SELECT id, dedupe_key')) {
        return Promise.resolve(job?.status === 'pending' ? [job] : [])
      }
      if (query.sql.includes('SELECT m.event_id')) {
        return Promise.resolve(target ? [target] : [])
      }
      if (query.sql.includes('SET payload')) {
        operations.push('remember')
        if (job) {
          job.payload = JSON.parse(String(query.params[0]))
        }
      }
      if (query.sql.includes('SET attempts')) {
        operations.push('retry')
        retryDelay = Number(query.params[1])
        if (job) {
          job.attempts = Number(query.params[0])
          job.status = String(query.params[3])
        }
      }
      if (query.sql.includes('DELETE FROM public.jobs')) {
        operations.push('finish')
        job = undefined
      }
      return Promise.resolve([])
    })
    function finishPayout() {
      operations.push('payout')
      if (target) {
        target.pending = false
      }
      return Promise.resolve(true)
    }
    mocks.updatePayouts.mockImplementation(finishPayout)
    mocks.syncPayouts.mockImplementation(finishPayout)
    const errors: { questionId: string; error: string }[] = []
    const finalizeEvent = mock(async (id: string) => {
      operations.push(id)
    })
    return {
      async run(deadline = Date.now() + 10000) {
        const { reconcilePendingResolutionPayouts } = await import('@/lib/sync/resolution-payout-reconciliation')
        await reconcilePendingResolutionPayouts(deadline, finalizeEvent, errors)
      },
      operations,
      errors,
      finalizeEvent,
      get job() {
        return job
      },
      get retryDelay() {
        return retryDelay
      },
      set maxAttempts(value: number) {
        if (job) {
          job.max_attempts = value
        }
      },
      set price(value: string | null) {
        if (target) {
          target.resolution_price = value
        }
      },
      removeTarget() {
        target = undefined
      },
    }
  }

  it('recovers a moved market and invalidates all recorded events before deleting the job', async () => {
    const sync = setup()
    await sync.run()
    expect(mocks.updatePayouts).toHaveBeenCalledWith(conditionId, 1)
    expect(mocks.syncPayouts).not.toHaveBeenCalled()
    expect(sync.operations).toEqual(['enqueue', 'remember', 'payout', 'old-event', 'current-event', 'finish'])
    expect(sync.job).toBeUndefined()
  })

  it('retries invalidation after payout completion without calling the chain again', async () => {
    const sync = setup()
    sync.price = null
    sync.finalizeEvent.mockRejectedValueOnce(new Error('cache failure'))
    await sync.run()
    expect(mocks.syncPayouts).toHaveBeenCalledTimes(1)
    expect(sync.job?.payload.eventIds).toEqual(['old-event', 'current-event'])
    expect(sync.retryDelay).toBe(10)
    expect(sync.errors).toEqual([{ questionId: conditionId, error: 'cache failure' }])
    await sync.run()
    expect(mocks.syncPayouts).toHaveBeenCalledTimes(1)
    expect(sync.job).toBeUndefined()
  })

  it('bounds incomplete payout retries and avoids work past the sync deadline', async () => {
    const sync = setup()
    sync.price = null
    mocks.syncPayouts.mockResolvedValue(false)
    await sync.run(Date.now() - 1)
    expect(sync.operations).toEqual([])
    for (let i = 0; i < 10; i++) {
      await sync.run()
    }
    expect(sync.job?.attempts).toBe(10)
    expect(sync.retryDelay).toBe(360)
    expect(sync.finalizeEvent).not.toHaveBeenCalled()
  })

  it('parks unrecoverable payouts after their stored retry budget', async () => {
    const sync = setup()
    sync.price = null
    sync.maxAttempts = 2
    mocks.syncPayouts.mockResolvedValue(false)
    await sync.run()
    expect(sync.job?.status).toBe('pending')
    await sync.run()
    expect(sync.job?.attempts).toBe(2)
    expect(sync.job?.status).toBe('failed')
    expect(sync.errors).toEqual([{ questionId: conditionId, error: 'Payout state is not complete yet' }])
    await sync.run()
    expect(mocks.syncPayouts).toHaveBeenCalledTimes(2)
  })

  it('stages finalization when the last payout attempt may have partially committed', async () => {
    const sync = setup()
    sync.maxAttempts = 1
    mocks.updatePayouts.mockRejectedValueOnce(new Error('payout write interrupted'))
    await sync.run()
    expect(sync.job?.status).toBe('failed')
    expect(sync.operations).toContain('stage-finalization')
    expect(sync.operations.indexOf('stage-finalization')).toBeLessThan(sync.operations.indexOf('retry'))
  })

  it('preserves durable event finalization even when the retry budget expires', async () => {
    const sync = setup()
    sync.maxAttempts = 1
    sync.finalizeEvent.mockRejectedValueOnce(new Error('cache failure'))
    await sync.run()
    expect(sync.job?.status).toBe('failed')
    expect(sync.operations).toContain('stage-finalization')
    expect(sync.operations.indexOf('stage-finalization')).toBeLessThan(sync.operations.indexOf('retry'))
  })

  it('finalizes the recorded event even if its payout target is removed', async () => {
    const sync = setup()
    sync.removeTarget()
    await sync.run()
    expect(mocks.updatePayouts).not.toHaveBeenCalled()
    expect(mocks.syncPayouts).not.toHaveBeenCalled()
    expect(sync.operations).toEqual(['enqueue', 'old-event', 'finish'])
    expect(sync.job).toBeUndefined()
  })
})
