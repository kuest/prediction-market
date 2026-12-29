import { afterEach, describe, expect, it, jest } from 'bun:test'

import { getHomeInitialCurrentTimestamp, HOME_INITIAL_EVENTS_CACHE_LIFE } from '@/lib/home-initial-events-cache'

import { useFakeTimers, useRealTimers } from '../bun-test-helpers'

describe('homeInitialEventsCache', () => {
  afterEach(() => {
    useRealTimers()
  })

  it('uses a fifteen-minute revalidation window for cached initial home events', () => {
    expect(HOME_INITIAL_EVENTS_CACHE_LIFE).toEqual({
      stale: 900,
      revalidate: 900,
      expire: 31_536_000,
    })
  })

  it('normalizes the runtime timestamp to current list-cache window, including five-minute rounds', () => {
    useFakeTimers()
    jest.setSystemTime(new Date('2026-05-11T12:34:56.789Z'))

    expect(getHomeInitialCurrentTimestamp()).toBe(Date.parse('2026-05-11T12:30:00.000Z'))
    jest.setSystemTime(new Date('2026-05-11T12:35:00.000Z'))
    expect(getHomeInitialCurrentTimestamp()).toBe(Date.parse('2026-05-11T12:35:00.000Z'))
    jest.setSystemTime(new Date('2026-05-11T12:44:59.999Z'))
    expect(getHomeInitialCurrentTimestamp()).toBe(Date.parse('2026-05-11T12:40:00.000Z'))
    jest.setSystemTime(new Date('2026-05-11T12:45:00.000Z'))
    expect(getHomeInitialCurrentTimestamp()).toBe(Date.parse('2026-05-11T12:45:00.000Z'))
  })
})
