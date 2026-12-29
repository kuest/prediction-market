import { PUBLIC_LISTING_PAGE_CACHE_LIFE } from '@/lib/public-listing-cache'

export const HOME_INITIAL_EVENTS_CACHE_LIFE = {
  stale: 900,
  revalidate: 900,
  expire: 31_536_000,
} as const

const HOME_INITIAL_EVENTS_TIMESTAMP_BUCKET_MS = PUBLIC_LISTING_PAGE_CACHE_LIFE.revalidate * 1_000

export function getHomeInitialCurrentTimestamp() {
  return Math.floor(Date.now() / HOME_INITIAL_EVENTS_TIMESTAMP_BUCKET_MS) * HOME_INITIAL_EVENTS_TIMESTAMP_BUCKET_MS
}
