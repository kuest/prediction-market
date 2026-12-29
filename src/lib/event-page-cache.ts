import type { Event } from '@/types'

export const EVENT_NOT_FOUND = 'Event not found'

export const PUBLIC_EVENT_PAGE_CACHE_LIFE = {
  stale: 60,
  revalidate: 60,
  expire: 3_660,
} as const

export const RESOLVED_EVENT_PAGE_CACHE_LIFE = {
  stale: 300,
  revalidate: 604_800,
  expire: 2_592_000,
} as const

export function isFinalEventPageStatus(status?: string) {
  return status === 'resolved' || status === 'archived'
}

const EVENT_PAGE_ON_CHANGE_CACHE_LIFE = {
  stale: 60,
  revalidate: Infinity,
  expire: Infinity,
} as const

type EventPageCacheState = Pick<
  Event,
  | 'status'
  | 'sports_event_id'
  | 'sports_event_slug'
  | 'sports_sport_slug'
  | 'sports_series_slug'
  | 'sports_section'
  | 'sports_live'
  | 'sports_ended'
  | 'sports_teams'
  | 'tags'
>

export function getEventPageCacheLife(event?: EventPageCacheState, isDegraded = false) {
  if (!event) {
    return PUBLIC_EVENT_PAGE_CACHE_LIFE
  }

  const isSports = Boolean(
    event.sports_event_id ||
    event.sports_event_slug ||
    event.sports_sport_slug ||
    event.sports_series_slug ||
    event.sports_section ||
    event.sports_live ||
    event.sports_ended ||
    event.sports_teams?.length ||
    event.tags?.some((tag) => tag.slug === 'sports'),
  )
  const isFinal = isFinalEventPageStatus(event.status)

  if (isDegraded) {
    return isFinal && !isSports ? { ...PUBLIC_EVENT_PAGE_CACHE_LIFE, revalidate: 900 } : PUBLIC_EVENT_PAGE_CACHE_LIFE
  }
  if (isSports) {
    return isFinal ? RESOLVED_EVENT_PAGE_CACHE_LIFE : PUBLIC_EVENT_PAGE_CACHE_LIFE
  }
  if (isFinal) {
    return { ...EVENT_PAGE_ON_CHANGE_CACHE_LIFE, stale: RESOLVED_EVENT_PAGE_CACHE_LIFE.stale }
  }
  return event.status === 'active' ? EVENT_PAGE_ON_CHANGE_CACHE_LIFE : PUBLIC_EVENT_PAGE_CACHE_LIFE
}
