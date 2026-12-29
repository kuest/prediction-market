import { expect, it } from 'bun:test'

import robots from '@/app/robots'

it('excludes training crawlers while preserving search and assistant access and the sitemap', async () => {
  const original = process.env.BUILD_PRERENDER_PUBLIC_SHELL
  process.env.BUILD_PRERENDER_PUBLIC_SHELL = 'true'
  try {
    const metadata = await robots()
    expect(metadata.rules).toEqual([
      { userAgent: ['GPTBot', 'ClaudeBot'], disallow: '/' },
      { userAgent: '*', allow: '/', disallow: ['/api/'] },
    ])
    expect(metadata.sitemap).toEndWith('/sitemap.xml')
  } finally {
    if (original === undefined) {
      delete process.env.BUILD_PRERENDER_PUBLIC_SHELL
    } else {
      process.env.BUILD_PRERENDER_PUBLIC_SHELL = original
    }
  }
})
