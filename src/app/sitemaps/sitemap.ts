import type { MetadataRoute } from 'next'

import {
  BASE_SITEMAP_ID,
  formatDateForSitemap,
  getDynamicSitemapEntriesById,
  getSitemapIds,
  getSitemapRenderOptions,
} from '@/lib/sitemap'
import { buildLocalizedSitemapEntries } from '@/lib/sitemap-partition'

const BASE_PATHS = ['/', '/activity', '/leaderboard', '/mentions', '/portfolio', '/predictions', '/tos'] as const

export async function generateSitemaps() {
  const sitemapIds = await getSitemapIds()
  return sitemapIds.map((id) => ({ id }))
}

interface Props {
  id: Promise<string>
}

export default async function sitemap({ id }: Props): Promise<MetadataRoute.Sitemap> {
  const sitemapId = await id
  const options = await getSitemapRenderOptions()
  const fallbackLastModified = formatDateForSitemap(new Date())
  const entries =
    sitemapId === BASE_SITEMAP_ID
      ? BASE_PATHS.map((path) => ({ path, lastModified: fallbackLastModified }))
      : await getDynamicSitemapEntriesById(sitemapId, options)

  return entries.flatMap((entry) => buildLocalizedSitemapEntries(entry, options))
}
