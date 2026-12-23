import { connection } from 'next/server'

import { getSitemapEntries } from '@/lib/sitemap'
import { buildSitemapXml, sitemapXmlResponse } from '@/lib/sitemap-xml'

export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  // The XML response is cached by HTTP until the same deadline as its data snapshot.
  await connection()
  const { file } = await params
  const child = file.endsWith('.xml') ? await getSitemapEntries(file.slice(0, -4)) : null

  if (!child) {
    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }

  return sitemapXmlResponse(buildSitemapXml(child.urls), child.refreshAt)
}
