import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { PgDialect } from 'drizzle-orm/pg-core'
import * as nextServer from 'next/server'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  findPublicEvent: mock(),
  getSeriesEventsBySeriesSlug: mock(),
  select: mock(),
  where: mock(),
}))

const query = {
  from: () => query,
  where: mocks.where,
  limit: mocks.findPublicEvent,
}

void mock.module('next/server', () => ({
  ...nextServer,
  connection: async () => {},
}))

void mock.module('@/lib/drizzle', () => ({ db: { select: mocks.select } }))
void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: { getSeriesEventsBySeriesSlug: mocks.getSeriesEventsBySeriesSlug },
}))

const { GET } = await import('@/app/api/events/series/route')

describe('event series history route', () => {
  beforeEach(() => {
    mocks.select.mockReset().mockReturnValue(query)
    mocks.where.mockReset().mockReturnValue(query)
    mocks.findPublicEvent.mockReset()
    mocks.getSeriesEventsBySeriesSlug.mockReset()
  })

  it('rejects a missing event slug without querying the database', async () => {
    const response = await GET(new Request('https://example.com/api/events/series'))

    expect(response.status).toBe(400)
    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.getSeriesEventsBySeriesSlug).not.toHaveBeenCalled()
  })

  it('does not disclose series history when the current event is missing or explicitly hidden', async () => {
    mocks.findPublicEvent.mockResolvedValue([])

    const response = await GET(new Request('https://example.com/api/events/series?eventSlug=hidden-event'))

    expect(response.status).toBe(404)
    expect(mocks.getSeriesEventsBySeriesSlug).not.toHaveBeenCalled()
  })

  it('uses the same current-event lookup as direct visits without restricting status or category visibility', async () => {
    mocks.findPublicEvent.mockResolvedValue([{ series_slug: 'btc-15m' }])
    const publicHistory = [{ id: 'public-round', slug: 'public-round', status: 'resolved' }]
    mocks.getSeriesEventsBySeriesSlug.mockResolvedValue({ data: publicHistory, error: null })

    const response = await GET(new Request('https://example.com/api/events/series?eventSlug=restricted-category-event'))
    const where = new PgDialect().sqlToQuery(mocks.where.mock.calls[0]![0])

    expect(response.status).toBe(200)
    expect(where.params).toEqual(['restricted-category-event', false])
    expect(where.sql).toContain('"events"."slug"')
    expect(where.sql).toContain('"events"."is_hidden"')
    expect(where.sql).not.toContain('status')
    expect(where.sql).not.toContain('hide_events')
    expect(mocks.getSeriesEventsBySeriesSlug).toHaveBeenCalledWith('btc-15m')
    await expect(response.json()).resolves.toEqual(publicHistory)
  })

  it('resolves the series from the event instead of accepting a caller-supplied series slug', async () => {
    const history = [{ id: 'old-round', slug: 'old-round', status: 'resolved' }]
    mocks.findPublicEvent.mockResolvedValue([{ series_slug: ' btc-15m ' }])
    mocks.getSeriesEventsBySeriesSlug.mockResolvedValue({ data: history, error: null })

    const response = await GET(
      new Request('https://example.com/api/events/series?eventSlug=live-round&seriesSlug=private-series'),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(mocks.getSeriesEventsBySeriesSlug).toHaveBeenCalledWith('btc-15m')
    await expect(response.json()).resolves.toEqual(history)
  })

  it('bounds the initial navigation payload without removing upcoming rounds', async () => {
    const upcoming = { id: 'next', slug: 'next', status: 'active' }
    const history = Array.from({ length: 20 }, (_, index) => ({
      id: `old-${index}`,
      slug: `old-${index}`,
      status: 'resolved',
    }))
    mocks.findPublicEvent.mockResolvedValue([{ series_slug: 'btc-15m' }])
    mocks.getSeriesEventsBySeriesSlug.mockResolvedValue({ data: [...history, upcoming], error: null })

    const response = await GET(new Request('https://example.com/api/events/series?eventSlug=old-0&view=navigation'))
    const data = await response.json()

    expect(mocks.getSeriesEventsBySeriesSlug).toHaveBeenCalledWith('btc-15m', {
      mode: 'navigation',
      currentSlug: 'old-0',
    })
    expect(data).toHaveLength(6)
    expect(data).toContainEqual(upcoming)
  })

  it('keeps a directly accessible current window that is excluded from the public series list', async () => {
    const current = {
      id: 'old',
      slug: 'old',
      status: 'resolved',
      series_slug: 'btc-15m',
      end_date: null,
      resolved_at: null,
      created_at: new Date('2026-12-18T10:00:00.000Z'),
    }
    mocks.findPublicEvent.mockResolvedValue([current])
    mocks.getSeriesEventsBySeriesSlug.mockResolvedValue({ data: [], error: null })

    const response = await GET(new Request('https://example.com/api/events/series?eventSlug=old&view=navigation'))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual([
      {
        id: 'old',
        slug: 'old',
        status: 'resolved',
        end_date: null,
        resolved_at: null,
        created_at: current.created_at.toISOString(),
      },
    ])
  })

  it('returns no history for an event without a series', async () => {
    mocks.findPublicEvent.mockResolvedValue([{ series_slug: null }])

    const response = await GET(new Request('https://example.com/api/events/series?eventSlug=single-event'))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual([])
    expect(mocks.getSeriesEventsBySeriesSlug).not.toHaveBeenCalled()
  })

  it('returns a retryable server error instead of treating a failed history query as empty', async () => {
    mocks.findPublicEvent.mockResolvedValue([{ series_slug: 'btc-15m' }])
    mocks.getSeriesEventsBySeriesSlug.mockResolvedValue({ data: null, error: 'unavailable' })

    const response = await GET(new Request('https://example.com/api/events/series?eventSlug=live-round'))

    expect(response.status).toBe(500)
  })
})
