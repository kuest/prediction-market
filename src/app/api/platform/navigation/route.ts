import { getExtracted } from 'next-intl/server'
import { connection, NextResponse } from 'next/server'

import { resolveSupportedLocale, SUPPORTED_LOCALES } from '@/i18n/locales'
import { loadPlatformMainTags } from '@/lib/platform-main-tags'
import { buildPlatformNavigationTags } from '@/lib/platform-navigation'

export async function GET(request: Request) {
  await connection()
  const requestedLocale = new URL(request.url).searchParams.get('locale')?.trim().toLowerCase()
  const locale = resolveSupportedLocale(requestedLocale)
  if (requestedLocale && !SUPPORTED_LOCALES.includes(requestedLocale as typeof locale)) {
    return NextResponse.json({ error: 'Unsupported locale' }, { status: 400 })
  }
  const [t, result] = await Promise.all([getExtracted({ locale }), loadPlatformMainTags(locale)])
  if (result.error) {
    return NextResponse.json({ error: 'Navigation unavailable' }, { status: 503 })
  }
  const tags = buildPlatformNavigationTags({
    mainTags: (result.data ?? []).map(({ slug, name, childs }) => ({ slug, name, childs })),
    globalChilds: result.globalChilds,
    trendingLabel: t('Trending'),
    newLabel: t('New'),
  })
  return NextResponse.json(
    tags.map(({ slug, name, childs }) => ({ slug, name, childs: childs.map(({ slug, name }) => ({ slug, name })) })),
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
