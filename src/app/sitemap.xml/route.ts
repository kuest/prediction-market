import { connection } from 'next/server'

import { getSitemapIndex } from '@/lib/sitemap'
import { escapeSitemapXml, sitemapXmlResponse } from '@/lib/sitemap-xml'

interface SitemapIndexEntry {
  id: string
  lastmod?: string
}

export async function GET() {
  await connection()
  const { siteUrl, entries, refreshAt } = await getSitemapIndex()
  const xml = buildSitemapIndexXml(siteUrl, entries)

  return sitemapXmlResponse(xml, refreshAt)
}

function buildSitemapIndexXml(siteUrl: string, entries: SitemapIndexEntry[]): string {
  const xmlEntries = entries
    .map((entry) => {
      const loc = `${siteUrl}/sitemaps/${entry.id}.xml`
      return [
        '  <sitemap>',
        `    <loc>${escapeSitemapXml(loc)}</loc>`,
        ...(entry.lastmod ? [`    <lastmod>${escapeSitemapXml(entry.lastmod)}</lastmod>`] : []),
        '  </sitemap>',
      ].join('\n')
    })
    .join('\n')

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    xmlEntries,
    '</sitemapindex>',
  ].join('\n')
}
