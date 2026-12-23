const SITEMAP_BATCH_MS = 30 * 60 * 1000
const SITEMAP_BATCH_OFFSET_MS = 60 * 1000

export function getNextSitemapRefreshAt(now: number): number {
  const elapsedSinceOffset = now - SITEMAP_BATCH_OFFSET_MS
  return (Math.floor(elapsedSinceOffset / SITEMAP_BATCH_MS) + 1) * SITEMAP_BATCH_MS + SITEMAP_BATCH_OFFSET_MS
}

export function getSitemapCacheLife(refreshAt: number, now = Date.now()) {
  // Route responses inherit the same deadline, even when first requested late in the batch.
  const revalidate = Math.max(1, Math.floor((refreshAt - now) / 1000))
  return {
    stale: 0,
    revalidate,
    // Allow stale-while-revalidate and stay above Next's short-lived prerender cutoff.
    expire: Math.max(301, revalidate + 60),
  }
}
