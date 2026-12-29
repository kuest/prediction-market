import { cacheLife, cacheTag } from 'next/cache'

import type { CategoryFaqContext } from '@/lib/category-faq'
import type { Event, HomeFeaturedEventCard, HomeFeaturedHotTopic, HomeFeaturedSideCardSettings } from '@/types'

import HomeClient from '@/app/[locale]/(platform)/(home)/_components/HomeClient'
import PlatformNavigationProvider from '@/app/[locale]/(platform)/_providers/PlatformNavigationProvider'
import FaqStructuredData from '@/components/seo/FaqStructuredData'
import { getRootLocale } from '@/i18n/root-locale'
import { cacheTags } from '@/lib/cache-tags'
import { buildTranslatedCategoryFaqItems } from '@/lib/category-faq-server'
import { listHomeEventsPage } from '@/lib/home-events-page'
import { getHomeFeaturedSideCard, listHomeFeaturedEvents, listHomeFeaturedHotTopics } from '@/lib/home-featured-events'
import { DEFAULT_HOME_FEATURED_SETTINGS } from '@/lib/home-featured-settings'
import { getHomeInitialCurrentTimestamp } from '@/lib/home-initial-events-cache'
import { getInitialHomeEventsSortBy } from '@/lib/home-route-sort'
import { loadPlatformNavigation } from '@/lib/platform-layout-navigation'
import { PUBLIC_LISTING_PAGE_CACHE_LIFE } from '@/lib/public-listing-cache'
import { loadRuntimeThemeSiteName } from '@/lib/theme-settings'

interface HomeContentProps {
  categoryFaqContext?: CategoryFaqContext
  currentTimestamp: number | null
  initialTag?: string
  initialMainTag?: string
}

export default async function HomeContent({
  categoryFaqContext,
  currentTimestamp,
  initialTag,
  initialMainTag,
}: HomeContentProps) {
  'use cache'
  cacheLife(PUBLIC_LISTING_PAGE_CACHE_LIFE)
  cacheTag(cacheTags.eventsList)

  const resolvedLocale = await getRootLocale()
  const initialTagSlug = initialTag ?? 'trending'
  const initialMainTagSlug = initialMainTag ?? initialTagSlug
  const shouldLoadFeaturedEvents = initialTagSlug === 'trending' && initialMainTagSlug === 'trending'
  const initialSortBy = getInitialHomeEventsSortBy(initialTagSlug)
  let initialCurrentTimestamp: number | null = null
  let initialEventsUpdatedAt = 0
  let initialHasMore = false

  let initialEvents: Event[] = []
  let initialFeaturedEvents: HomeFeaturedEventCard[] = []
  let initialFeaturedHotTopics: HomeFeaturedHotTopic[] = []
  let initialFeaturedSideCard: HomeFeaturedSideCardSettings = DEFAULT_HOME_FEATURED_SETTINGS.sideCard

  const initialEventsPromise = listHomeEventsPage({
    cardPayload: true,
    tag: initialTagSlug,
    mainTag: initialMainTagSlug,
    search: '',
    userId: '',
    bookmarked: false,
    locale: resolvedLocale,
    currentTimestamp: currentTimestamp ?? getHomeInitialCurrentTimestamp(),
    includeUpdatedAt: true,
    ...(initialSortBy && { sortBy: initialSortBy }),
  })
    .then(({ data: events, error, currentTimestamp: resolvedCurrentTimestamp, hasMore, updatedAt }) => ({
      events: error ? [] : (events ?? []),
      currentTimestamp: resolvedCurrentTimestamp ?? null,
      updatedAt: error ? 0 : (updatedAt ?? 0),
      hasMore: !error && hasMore === true,
    }))
    .catch((error) => {
      console.error('Failed to load initial home events', error)
      return { events: [], currentTimestamp: null, updatedAt: 0, hasMore: false }
    })

  const featuredEventsPromise = shouldLoadFeaturedEvents
    ? (async () => {
        try {
          const [featuredEventsResult, featuredHotTopicsResult] = await Promise.allSettled([
            listHomeFeaturedEvents(resolvedLocale),
            listHomeFeaturedHotTopics(resolvedLocale),
          ])
          const featuredEvents = featuredEventsResult.status === 'fulfilled' ? featuredEventsResult.value : []
          const featuredHotTopics = featuredHotTopicsResult.status === 'fulfilled' ? featuredHotTopicsResult.value : []

          if (featuredEventsResult.status === 'rejected') {
            console.error('Failed to load home featured markets', featuredEventsResult.reason)
          }
          if (featuredHotTopicsResult.status === 'rejected') {
            console.error('Failed to load home featured hot topics', featuredHotTopicsResult.reason)
          }

          const featuredSideCard =
            featuredEvents.length > 0
              ? await getHomeFeaturedSideCard(featuredEvents, featuredHotTopics, resolvedLocale)
              : DEFAULT_HOME_FEATURED_SETTINGS.sideCard

          return {
            featuredEvents,
            featuredHotTopics,
            featuredSideCard,
          }
        } catch (error) {
          console.error('Failed to load home featured events', error)
          return {
            featuredEvents: [],
            featuredHotTopics: [],
            featuredSideCard: DEFAULT_HOME_FEATURED_SETTINGS.sideCard,
          }
        }
      })()
    : Promise.resolve({
        featuredEvents: [],
        featuredHotTopics: [],
        featuredSideCard: DEFAULT_HOME_FEATURED_SETTINGS.sideCard,
      })

  const [initialEventsResult, featuredEventsResult, siteName, navigation] = await Promise.all([
    initialEventsPromise,
    featuredEventsPromise,
    categoryFaqContext ? loadRuntimeThemeSiteName() : Promise.resolve(''),
    loadPlatformNavigation(resolvedLocale),
  ])

  initialEvents = initialEventsResult.events
  initialCurrentTimestamp = initialEventsResult.currentTimestamp
  initialEventsUpdatedAt = initialEventsResult.updatedAt
  initialHasMore = initialEventsResult.hasMore
  initialFeaturedEvents = featuredEventsResult.featuredEvents
  initialFeaturedHotTopics = featuredEventsResult.featuredHotTopics
  initialFeaturedSideCard = featuredEventsResult.featuredSideCard

  const categoryFaqItems = categoryFaqContext
    ? await buildTranslatedCategoryFaqItems({
        ...categoryFaqContext,
        popularEventTitles: initialEvents.slice(0, 3).map((event) => event.title),
        locale: resolvedLocale,
        siteName,
      })
    : []

  return (
    <>
      <FaqStructuredData items={categoryFaqItems} />
      <main className="container grid gap-4 py-4">
        <PlatformNavigationProvider {...navigation}>
          <HomeClient
            categoryFaqItems={categoryFaqItems}
            initialFeaturedEvents={initialFeaturedEvents}
            initialFeaturedHotTopics={initialFeaturedHotTopics}
            initialFeaturedSideCard={initialFeaturedSideCard}
            initialEvents={initialEvents}
            initialEventsUpdatedAt={initialEventsUpdatedAt}
            initialHasMore={initialHasMore}
            initialCurrentTimestamp={initialCurrentTimestamp}
            initialTag={initialTagSlug}
            initialMainTag={initialMainTagSlug}
          />
        </PlatformNavigationProvider>
      </main>
    </>
  )
}
