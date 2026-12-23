import { describe, expect, it } from 'bun:test'

import { SUPPORTED_LOCALES } from '@/i18n/locales'
import { buildLocalizedSitemapEntries, partitionSitemapEntries } from '@/lib/sitemap-partition'
import { buildSitemapXml } from '@/lib/sitemap-xml'

const options = {
  siteUrl: 'https://markets.example',
  locales: SUPPORTED_LOCALES,
}

describe('sitemap partitions', () => {
  it('counts localized URLs and keeps each route and its alternates together', () => {
    const entries = Array.from({ length: 6001 }, (_, index) => ({
      path: `/event/example-${index}`,
      lastModified: '2026-12-01',
    }))
    const chunks = partitionSitemapEntries(entries, { ...options, locales: options.locales.slice(0, 1) })

    expect(chunks.map((chunk) => chunk.length)).toEqual([6000, 1])
    expect(chunks.flat()).toEqual(entries)
    expect(buildLocalizedSitemapEntries(entries[0], options)).toContainEqual({
      url: 'https://markets.example/pt/event/example-0',
      lastModified: '2026-12-01',
      alternates: {
        languages: Object.fromEntries([
          ...SUPPORTED_LOCALES.map((locale) => [
            locale,
            `https://markets.example${locale === 'en' ? '' : `/${locale}`}/event/example-0`,
          ]),
          ['x-default', 'https://markets.example/event/example-0'],
        ]),
      },
    })
  })

  it('splits below the XML byte budget even before reaching the URL limit', () => {
    const entries = Array.from({ length: 240 }, (_, index) => ({
      path: `/event/${'界'.repeat(90)}-${index}`,
      lastModified: '2026-12-01',
    }))
    const chunks = partitionSitemapEntries(entries, options)

    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.flat()).toEqual(entries)
    for (const chunk of chunks) {
      const localized = chunk.flatMap((entry) => buildLocalizedSitemapEntries(entry, options))
      expect(Buffer.byteLength(buildSitemapXml(localized), 'utf8')).toBeLessThan(4 * 1024 * 1024)
    }
  })

  it('does not emit an empty file', () => {
    expect(partitionSitemapEntries([], options)).toEqual([])
  })
})
