import { connection } from 'next/server'

import { getSitemapEntries } from '@/lib/sitemap'
import { buildSitemapXml, sitemapXmlResponse } from '@/lib/sitemap-xml'

const LEGACY_CLOSED_FIRST_CHUNK = /^(events-closed-\d{4}-\d{2})-001\.xml$/

export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  // The XML response is cached by HTTP until the same deadline as its data snapshot.
  await connection()
  const { file } = await params
  const legacyClosedId = LEGACY_CLOSED_FIRST_CHUNK.exec(file)?.[1]
  if (legacyClosedId) {
    return new Response(null, {
      status: 308,
      headers: { Location: `/sitemaps/${legacyClosedId}.xml` },
    })
  }

  const child = file.endsWith('.xml') ? await getSitemapEntries(file.slice(0, -4)) : null

  if (!child) {
    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }

  return sitemapXmlResponse(buildSitemapXml(child.urls), child.refreshAt)
}
