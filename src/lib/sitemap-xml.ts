import type { MetadataRoute } from 'next'

import { cacheTags } from '@/lib/cache-tags'

const XML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
}

export function escapeSitemapXml(value: string) {
  return value.replace(/[&<>"']/g, (character) => XML_ENTITIES[character])
}

export function buildSitemapXml(entries: MetadataRoute.Sitemap) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
  ]

  for (const entry of entries) {
    lines.push('<url>', `<loc>${escapeSitemapXml(entry.url)}</loc>`)
    for (const [language, href] of Object.entries(entry.alternates?.languages ?? {})) {
      if (href) {
        lines.push(
          `<xhtml:link rel="alternate" hreflang="${escapeSitemapXml(language)}" href="${escapeSitemapXml(href.toString())}" />`,
        )
      }
    }
    if (entry.lastModified) {
      const lastModified = entry.lastModified instanceof Date ? entry.lastModified.toISOString() : entry.lastModified
      lines.push(`<lastmod>${escapeSitemapXml(lastModified)}</lastmod>`)
    }
    lines.push('</url>')
  }

  lines.push('</urlset>')
  return lines.join('\n')
}

export function sitemapXmlResponse(xml: string, refreshAt: number) {
  const maxAge = Math.max(0, Math.floor((refreshAt - Date.now()) / 1000))

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      // Share the same batch deadline with non-Vercel CDNs, without caching in browsers.
      'Cache-Control': `public, max-age=0, s-maxage=${maxAge}, must-revalidate`,
      'Vercel-CDN-Cache-Control': `public, max-age=${maxAge}`,
      'Vercel-Cache-Tag': cacheTags.sitemap,
    },
  })
}
