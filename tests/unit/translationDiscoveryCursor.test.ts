import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { createHash } from 'node:crypto'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  select: mock(),
  insert: mock(),
  update: mock(),
}))

void mock.module('@/lib/drizzle', () => ({ db: mocks }))
void mock.module('@/i18n/locale-settings', () => ({
  loadAutomaticTranslationsEnabled: async () => true,
  loadEnabledLocales: async () => ['en', 'de'],
  loadRulesTranslationsEnabled: async () => false,
}))
void mock.module('@/lib/ai/market-context-config', () => ({
  loadOpenRouterProviderSettings: async () => ({ configured: true, apiKey: 'fixture', model: 'fixture' }),
}))
void mock.module('@/lib/translations/cache', () => ({ invalidateEventTranslations: () => {} }))
void mock.module('@/lib/sync/cron-route', () => ({
  handleCronRoute: async ({ handler }: { handler: () => Promise<unknown> }) => Response.json(await handler()),
  buildCronJsonResponse: Response.json,
}))

const { GET } = await import('@/app/api/sync/translations/enqueue/route')
const dialect = new PgDialect()

function fixtureId(index: number) {
  return String(index).padStart(26, '0')
}

const sources = Array.from({ length: 550 }, (_, index) => ({
  id: fixtureId(index + 1),
  title: `Fixture ${index + 1}`,
}))
let existingJobsPending = false
const markers = new Map<string, string>()
const reads: { table: string; after?: string; columns: string[] }[] = []

function sourceHash(title: string) {
  return createHash('sha256').update(title).digest('hex')
}

describe('translation discovery cursors', () => {
  beforeEach(() => {
    existingJobsPending = false
    markers.clear()
    reads.length = 0
    mocks.select.mockReset().mockImplementation((columns) => {
      let table = ''
      let parameters: unknown[] = []
      let after: string | undefined
      let limit = Number.POSITIVE_INFINITY
      const query = {
        from: (value: Parameters<typeof getTableName>[0]) => {
          table = getTableName(value)
          return query
        },
        where: (predicate: Parameters<PgDialect['sqlToQuery']>[0] | undefined) => {
          if (predicate) {
            const { sql, params } = dialect.sqlToQuery(predicate)
            parameters = params
            if (table === 'events' && sql.includes(' > ')) {
              after = params.find((value) => typeof value === 'string' && value.length === 26) as string
            }
          }
          return query
        },
        orderBy: () => query,
        limit: (value: number) => {
          limit = value
          return query
        },
        then: (resolve: (value: unknown[]) => unknown) => {
          reads.push({ table, after, columns: Object.keys(columns ?? {}) })
          const ids = parameters.filter((value) => typeof value === 'string' && value.length === 26)
          if (table === 'settings') {
            return resolve([...markers].map(([key, value]) => ({ key, value })))
          }
          if (table === 'events') {
            const selected = after ? sources.filter((row) => row.id > after) : sources
            return resolve(
              (!after && ids.length > 0 ? selected.filter((row) => ids.includes(row.id)) : selected).slice(0, limit),
            )
          }
          if (table === 'jobs' && existingJobsPending) {
            const keys = parameters.filter(
              (value): value is string => typeof value === 'string' && value.endsWith(':de'),
            )
            return resolve(
              keys.map((dedupe_key) => ({
                job_type: 'translate_event_title',
                dedupe_key,
                status: 'pending',
                payload: {},
              })),
            )
          }
          if (table === 'event_translations') {
            if (existingJobsPending) {
              return resolve([])
            }
            return resolve(
              sources
                .filter((row) => ids.includes(row.id))
                .map((row) => ({
                  event_id: row.id,
                  locale: 'de',
                  is_manual: false,
                  source_hash: sourceHash(row.title),
                })),
            )
          }
          return resolve([])
        },
      }
      return query
    })
    mocks.insert.mockReset().mockImplementation(() => ({
      values: ({ key, value }: { key: string; value: string }) => ({
        onConflictDoNothing: async () => {
          markers.set(key, value)
        },
      }),
    }))
    mocks.update.mockReset().mockImplementation(() => ({
      set: ({ value }: { value: string }) => ({
        where: async (predicate: Parameters<PgDialect['sqlToQuery']>[0]) => {
          const [, key, original] = dialect.sqlToQuery(predicate).params as string[]
          if (markers.get(key!) === original) {
            markers.set(key!, value)
          }
        },
      }),
    }))
  })

  it('continues bounded scans on the next run, wraps at the end and does not rescan exhausted sources', async () => {
    const request = new Request('https://example.test/api/sync/translations/enqueue')
    const first = await GET(request)
    expect(first.status).toBe(200)
    expect(markers.get('deterministic')).toBe(fixtureId(500))
    expect(markers.get('event-title')).toBe(fixtureId(500))
    expect(reads.filter((read) => read.table === 'events')).toHaveLength(10)
    expect(reads.filter((read) => read.table === 'events').every((read) => !read.columns.includes('rules'))).toBe(true)
    expect(reads.filter((read) => read.table === 'tags')).toHaveLength(1)

    reads.length = 0
    const second = await GET(request)
    expect(second.status).toBe(200)
    expect(markers.get('deterministic')).toBe('')
    expect(markers.get('event-title')).toBe('')
    const eventReads = reads.filter((read) => read.table === 'events')
    expect(eventReads).toHaveLength(2)
    expect(eventReads.every((read) => read.after === fixtureId(500))).toBe(true)
    expect(reads.filter((read) => read.table === 'tags')).toHaveLength(1)
  })

  it('does not get stuck behind already queued jobs that consume no new enqueue capacity', async () => {
    existingJobsPending = true
    const response = await GET(new Request('https://example.test/api/sync/translations/enqueue'))
    expect(response.status).toBe(200)
    expect(markers.get('event-title')).toBe(fixtureId(500))
    expect(reads.filter((read) => read.table === 'events')).toHaveLength(10)
  })

  it('checks only explicitly changed events without touching persistent reconciliation cursors', async () => {
    markers.set('event-title', fixtureId(500))
    const request = new Request(`https://example.test/api/sync/translations/enqueue?event_ids=${fixtureId(2)}`)
    const response = await GET(request)
    expect(response.status).toBe(200)
    expect(reads.filter((read) => read.table === 'events')).toHaveLength(2)
    expect(reads.some((read) => read.table === 'settings' || read.table === 'tags')).toBe(false)
    expect(markers.get('event-title')).toBe(fixtureId(500))
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
