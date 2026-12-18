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

export function getEventPageCacheLife(status?: string) {
  return isFinalEventPageStatus(status) ? RESOLVED_EVENT_PAGE_CACHE_LIFE : PUBLIC_EVENT_PAGE_CACHE_LIFE
}
