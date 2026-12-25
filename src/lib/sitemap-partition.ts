import type { MetadataRoute } from 'next'

import type { SupportedLocale } from '@/i18n/locales'

import { DEFAULT_LOCALE } from '@/i18n/locales'
import { withLocalePrefix } from '@/lib/locale-path'

export interface SitemapRouteEntry {
  path: string
  lastModified?: string
}

export interface SitemapRenderOptions {
  siteUrl: string
  locales: readonly SupportedLocale[]
}

const MAX_LOCALIZED_URLS = 6_000
// Leave room below the hosting platform's 4.5 MB buffered response limit.
const TARGET_XML_BYTES = 4 * 1024 * 1024
const XML_DOCUMENT_OVERHEAD_BYTES = 1024
const XML_URL_MARKUP_BYTES = 96
const XML_ALTERNATE_MARKUP_BYTES = 80

function buildRouteLinks(path: string, { siteUrl, locales }: SitemapRenderOptions) {
  const baseUrl = siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`
  const enabledLocales = locales.length > 0 ? locales : [DEFAULT_LOCALE]
  const urls = enabledLocales.map((locale) => ({
    locale,
    url: new URL(withLocalePrefix(path, locale), baseUrl).href,
  }))
  const defaultUrl = urls.find(({ locale }) => locale === DEFAULT_LOCALE)?.url ?? new URL(path, baseUrl).href

  return { urls, defaultUrl }
}

export function buildLocalizedSitemapEntries(
  { path, lastModified }: SitemapRouteEntry,
  options: SitemapRenderOptions,
): MetadataRoute.Sitemap {
  const { urls, defaultUrl } = buildRouteLinks(path, options)
  const languages = Object.fromEntries(urls.map(({ locale, url }) => [locale, url]))
  languages['x-default'] = defaultUrl

  return urls.map(({ url }) => ({ url, lastModified, alternates: { languages } }))
}

function estimateXmlBytes(value: string) {
  // Reserve up to six bytes for each character that may be XML-escaped.
  return Buffer.byteLength(value, 'utf8') + (value.match(/[&<>"']/g)?.length ?? 0) * 5
}

export function partitionSitemapEntries(entries: SitemapRouteEntry[], options: SitemapRenderOptions) {
  const chunks: SitemapRouteEntry[][] = []
  let chunk: SitemapRouteEntry[] = []
  let chunkBytes = XML_DOCUMENT_OVERHEAD_BYTES
  let chunkUrlCount = 0

  for (const entry of entries) {
    const { urls, defaultUrl } = buildRouteLinks(entry.path, options)
    const urlBytes = urls.reduce((total, { url }) => total + estimateXmlBytes(url), 0)
    // Each localized row repeats every language link, including x-default.
    const alternateBytes = urlBytes + estimateXmlBytes(defaultUrl) + (urls.length + 1) * XML_ALTERNATE_MARKUP_BYTES
    const entryBytes =
      urlBytes + urls.length * (alternateBytes + XML_URL_MARKUP_BYTES + estimateXmlBytes(entry.lastModified ?? ''))

    if (
      chunk.length > 0 &&
      (chunkUrlCount + urls.length > MAX_LOCALIZED_URLS || chunkBytes + entryBytes > TARGET_XML_BYTES)
    ) {
      chunks.push(chunk)
      chunk = []
      chunkBytes = XML_DOCUMENT_OVERHEAD_BYTES
      chunkUrlCount = 0
    }

    chunk.push(entry)
    chunkBytes += entryBytes
    chunkUrlCount += urls.length
  }

  if (chunk.length > 0) {
    chunks.push(chunk)
  }

  return chunks
}
