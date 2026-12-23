import { describe, expect, it, jest } from 'bun:test'

import { getNextSitemapRefreshAt, getSitemapCacheLife } from '@/lib/sitemap-cache'
import { buildSitemapXml, sitemapXmlResponse } from '@/lib/sitemap-xml'

import { useFakeTimers, useRealTimers } from '../bun-test-helpers'

describe('sitemap cache cadence', () => {
  it('refreshes in half-hour batches, one minute after market boundaries', () => {
    const start = Date.parse('2026-12-02T12:01:00Z')
    const refreshAt = Date.parse('2026-12-02T12:31:00Z')

    expect(getNextSitemapRefreshAt(start)).toBe(refreshAt)
    expect(getNextSitemapRefreshAt(Date.parse('2026-12-02T12:30:59Z'))).toBe(refreshAt)
    expect(getNextSitemapRefreshAt(refreshAt)).toBe(Date.parse('2026-12-02T13:01:00Z'))
    expect(getSitemapCacheLife(refreshAt, start).revalidate).toBe(1800)
  })

  it('does not restart the freshness window when another file is generated', () => {
    const refreshAt = Date.parse('2026-12-02T12:31:00Z')

    expect(getSitemapCacheLife(refreshAt, Date.parse('2026-12-02T12:26:00Z')).revalidate).toBe(300)
    expect(getSitemapCacheLife(refreshAt, Date.parse('2026-12-02T12:30:50Z')).revalidate).toBe(10)
    expect(getSitemapCacheLife(refreshAt, refreshAt + 1000).revalidate).toBe(1)
  })

  it('does not give an expired snapshot a new public cache window', () => {
    const refreshAt = Date.parse('2026-12-02T12:31:00Z')

    useFakeTimers()
    try {
      jest.setSystemTime(new Date('2026-12-02T12:30:50Z'))
      expect(sitemapXmlResponse('<urlset/>', refreshAt).headers.get('cache-control')).toBe(
        'public, max-age=0, s-maxage=10, must-revalidate',
      )
      expect(sitemapXmlResponse('<urlset/>', refreshAt).headers.get('vercel-cdn-cache-control')).toBe(
        'public, max-age=10',
      )
      jest.setSystemTime(new Date('2026-12-02T12:31:01Z'))
      expect(sitemapXmlResponse('<urlset/>', refreshAt).headers.get('cache-control')).toBe(
        'public, max-age=0, s-maxage=0, must-revalidate',
      )
      expect(sitemapXmlResponse('<urlset/>', refreshAt).headers.get('vercel-cdn-cache-control')).toBe(
        'public, max-age=0',
      )
    } finally {
      useRealTimers()
    }
  })

  it('escapes XML entities in the served URL and its language links', () => {
    const url = 'https://markets.example/event/example?left=one&right=two'
    const xml = buildSitemapXml([{ url, alternates: { languages: { en: url } } }])

    expect(xml).toContain('<loc>https://markets.example/event/example?left=one&amp;right=two</loc>')
    expect(xml).toContain('href="https://markets.example/event/example?left=one&amp;right=two"')
  })
})
