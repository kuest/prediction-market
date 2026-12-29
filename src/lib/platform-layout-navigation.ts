import { getExtracted } from 'next-intl/server'
import { cacheLife, cacheTag } from 'next/cache'

import type { SupportedLocale } from '@/i18n/locales'

import { DEFAULT_LOCALE } from '@/i18n/locales'
import { getRootLocale } from '@/i18n/root-locale'
import { cacheTags } from '@/lib/cache-tags'
import { hasDatabaseEnv } from '@/lib/db/env'
import { TagRepository } from '@/lib/db/queries/tag'
import { loadPlatformMainTags } from '@/lib/platform-main-tags'
import { buildChildParentMap, buildPlatformNavigationTags } from '@/lib/platform-navigation'
import { deferPublicShellPrerenderIfNeeded } from '@/lib/public-shell-rendering'

async function loadCachedPlatformNavigation(locale: SupportedLocale) {
  'use cache'

  cacheTag(cacheTags.mainTags(locale), cacheTags.mainTagStructure, cacheTags.mainTagCounts)
  const [t, { data: mainTags, globalChilds }] = await Promise.all([
    getExtracted({ locale }),
    loadPlatformMainTags(locale),
  ])

  return {
    tags: buildPlatformNavigationTags({
      mainTags: (mainTags ?? []).map(({ slug, name, childs, sidebarItems }) => ({ slug, name, childs, sidebarItems })),
      globalChilds,
      trendingLabel: t('Trending'),
      newLabel: t('New'),
    }),
    childParentMap: buildChildParentMap(mainTags ?? []),
  }
}

export type PlatformLayoutNavigation = Awaited<ReturnType<typeof loadCachedPlatformNavigation>>

async function loadCachedPlatformLayoutNavigation(locale: SupportedLocale): Promise<PlatformLayoutNavigation> {
  'use cache'

  cacheTag(cacheTags.mainTagStructure)
  const [t, { data, error }] = await Promise.all([getExtracted({ locale }), TagRepository.getMainTagStructure(locale)])
  if (data && data.length > 0 && data.length <= 120 && locale !== DEFAULT_LOCALE) {
    cacheTag(...data.map(({ id }) => cacheTags.mainTagName(id, locale)))
  }
  if (error || (data?.length ?? 0) > 120) {
    cacheLife({ stale: 300, revalidate: 300, expire: 3_600 })
  } else {
    cacheLife('max')
  }

  return {
    tags: buildPlatformNavigationTags({
      mainTags: (data ?? []).map(({ slug, name }) => ({ slug, name, childs: [] })),
      trendingLabel: t('Trending'),
      newLabel: t('New'),
    }),
    childParentMap: {},
  }
}

export async function loadPlatformNavigation(locale: SupportedLocale): Promise<PlatformLayoutNavigation> {
  if (!hasDatabaseEnv()) {
    return { tags: [], childParentMap: {} }
  }
  return loadCachedPlatformNavigation(locale)
}

export async function loadPlatformLayoutNavigation(): Promise<PlatformLayoutNavigation> {
  // Layout segments render independently. Defer before entering the cache so
  // Docker builds without runtime env do not capture an empty navigation tree.
  await deferPublicShellPrerenderIfNeeded()

  // An explicit prerender override can skip deferral even without database env.
  if (!hasDatabaseEnv()) {
    return { tags: [], childParentMap: {} }
  }

  const locale = await getRootLocale()
  return loadCachedPlatformLayoutNavigation(locale)
}
