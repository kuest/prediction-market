import type { NextRequest } from 'next/server'

import { describe, expect, it, mock } from 'bun:test'

void mock.module('@/lib/theme-settings', () => ({
  loadRuntimeThemeState: async () => ({
    site: { name: 'Markets', logoUrl: null },
    theme: { dark: {}, light: {}, radius: null },
  }),
}))

void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: {
    listEventMarketSlugs: async () => ({ data: ['initial-market'] }),
  },
}))

void mock.module('@/lib/site-url', () => ({
  default: () => 'https://operator.example',
}))

async function renderWidget(category: string, mainTag: string) {
  const { GET } = await import('@/app/market.html/route')
  const url = new URL('https://operator.example/market.html')
  url.searchParams.set('category', category)
  url.searchParams.set('mainTag', mainTag)
  const response = await GET(new Request(url) as NextRequest)

  expect(response.status).toBe(200)
  const html = await response.text()
  return new DOMParser().parseFromString(html, 'text/html')
}

describe('market widget inline configuration', () => {
  it('retains normal category routing and initial market selection', async () => {
    const html = await renderWidget('football', 'sports')
    expect(html.querySelector('markets-market-embed')?.getAttribute('market')).toBe('initial-market')
    expect(html.scripts[2]?.textContent).toContain('const category = "football";')
    expect(html.scripts[2]?.textContent).toContain('const mainCategory = "sports";')
  })

  it('keeps less-than characters out of inline script markup without changing their JSON values', async () => {
    const html = await renderWidget('left<right', '1<2')
    const script = html.scripts[2]?.textContent ?? ''
    const category = script.match(/const category = (.*);/)?.[1] ?? ''
    const mainCategory = script.match(/const mainCategory = (.*);/)?.[1] ?? ''

    expect(category).not.toContain('<')
    expect(mainCategory).not.toContain('<')
    expect(JSON.parse(category)).toBe('left<right')
    expect(JSON.parse(mainCategory)).toBe('1<2')
  })
})
