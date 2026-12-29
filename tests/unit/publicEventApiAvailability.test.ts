import { beforeEach, describe, expect, it, mock } from 'bun:test'

import { EVENT_NOT_FOUND } from '@/lib/event-page-cache'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  getEventBySlug: mock(),
  findFirst: mock(),
  loadRuntimeThemeState: mock(),
}))

void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: { getEventBySlug: mocks.getEventBySlug },
}))
void mock.module('@/lib/drizzle', () => ({
  db: { query: { markets: { findFirst: mocks.findFirst } } },
}))
void mock.module('@/lib/theme-settings', () => ({
  loadRuntimeThemeState: mocks.loadRuntimeThemeState,
}))

describe('public event API availability', () => {
  beforeEach(() => {
    mocks.getEventBySlug.mockReset()
    mocks.findFirst.mockReset()
    mocks.findFirst.mockResolvedValue({ event: { slug: 'test-event' } })
    mocks.loadRuntimeThemeState.mockReset()
    mocks.loadRuntimeThemeState.mockResolvedValue({})
  })

  async function eventEmbed() {
    const { GET } = await import('@/app/api/embed/events/slug/[slug]/route')
    return GET(new Request('https://example.com/api/embed/events/slug/test-event'), {
      params: Promise.resolve({ slug: 'test-event' }),
    })
  }

  async function marketEmbed() {
    const { GET } = await import('@/app/api/embed/markets/slug/[slug]/route')
    return GET(new Request('https://example.com/api/embed/markets/slug/test-market'), {
      params: Promise.resolve({ slug: 'test-market' }),
    })
  }

  async function ogEvent() {
    const { GET } = await import('@/app/api/og/event/route')
    return GET(new Request('https://example.com/api/og/event?slug=test-event'))
  }

  it.each([eventEmbed, marketEmbed, ogEvent])('only returns 404 for confirmed absence', async (request) => {
    mocks.getEventBySlug.mockResolvedValueOnce({ data: null, error: EVENT_NOT_FOUND })
    expect((await request()).status).toBe(404)
    mocks.getEventBySlug.mockResolvedValueOnce({ data: null, error: 'Temporary database error.' })
    expect((await request()).status).toBe(503)
    mocks.getEventBySlug.mockRejectedValueOnce(new Error('database unavailable'))
    expect((await request()).status).toBe(503)
    mocks.getEventBySlug.mockResolvedValueOnce({ data: null, error: null })
    expect((await request()).status).toBe(503)
  })

  it('distinguishes direct market lookup failure from absence and preserves CORS', async () => {
    mocks.findFirst.mockResolvedValueOnce(undefined)
    expect((await marketEmbed()).status).toBe(404)
    mocks.findFirst.mockRejectedValueOnce(new Error('database unavailable'))
    const response = await marketEmbed()
    expect(response.status).toBe(503)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
  })
})
