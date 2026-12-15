export const PUBLIC_EVENT_PAGE_CACHE_LIFE = {
  stale: 60,
  revalidate: 60,
  expire: 3_660,
} as const

export const DEGRADED_EVENT_PAGE_CACHE_LIFE = {
  stale: 30,
  revalidate: 5,
  expire: 60,
} as const
