import type { Event } from '@/types'

export const PUBLIC_EVENT_PAGE_CACHE_LIFE = {
  stale: 60,
  revalidate: 60,
  expire: 3_660,
} as const

const STABLE_EVENT_PAGE_CACHE_LIFE = {
  ...PUBLIC_EVENT_PAGE_CACHE_LIFE,
  revalidate: 300,
} as const

export const RESOLVED_EVENT_PAGE_CACHE_LIFE = {
  stale: 300,
  revalidate: 604_800,
  expire: 2_592_000,
} as const

export function isFinalEventPageStatus(status?: string) {
  return status === 'resolved' || status === 'archived'
}

type EventPageCacheState = Pick<
  Event,
  | 'status'
  | 'series_slug'
  | 'series_recurrence'
  | 'has_live_chart'
  | 'sports_event_id'
  | 'sports_event_slug'
  | 'sports_sport_slug'
  | 'sports_series_slug'
  | 'sports_section'
  | 'sports_live'
  | 'main_tag'
>

export function getEventPageCacheLife(event?: EventPageCacheState) {
  if (isFinalEventPageStatus(event?.status)) {
    return RESOLVED_EVENT_PAGE_CACHE_LIFE
  }

  // Series and sports pages render time-sensitive state on the server.
  const isTimeSensitive =
    event?.series_slug ||
    event?.series_recurrence ||
    event?.has_live_chart ||
    event?.sports_event_id ||
    event?.sports_event_slug ||
    event?.sports_sport_slug ||
    event?.sports_series_slug ||
    event?.sports_section ||
    event?.sports_live ||
    event?.main_tag === 'sports'

  return event?.status === 'active' && !isTimeSensitive ? STABLE_EVENT_PAGE_CACHE_LIFE : PUBLIC_EVENT_PAGE_CACHE_LIFE
}
