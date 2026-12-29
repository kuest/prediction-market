import type { Metadata } from 'next'

import { cacheLife, cacheTag } from 'next/cache'
import { notFound } from 'next/navigation'

import EventContent from '@/app/[locale]/(platform)/event/[slug]/_components/EventContent'
import EventStructuredData from '@/components/seo/EventStructuredData'
import { permanentRedirect, redirect } from '@/i18n/navigation'
import { getRootLocale } from '@/i18n/root-locale'
import { cacheTags } from '@/lib/cache-tags'
import { buildTranslatedEventFaqItems } from '@/lib/event-faq-server'
import { buildEventPageMetadata } from '@/lib/event-open-graph'
import { getEventPageCacheLife } from '@/lib/event-page-cache'
import { getEventRouteBySlug, loadEventPagePublicContentData } from '@/lib/event-page-data'
import { createEventPageReadTracker } from '@/lib/event-page-read-tracker'
import { isRedundantSettledUpDownMarket, resolveEventMarketPath, resolveEventPagePath } from '@/lib/events-routing'
import {
  getPublicShellStaticParams,
  shouldBypassPublicShellPlaceholder,
  STATIC_PARAMS_PLACEHOLDER,
} from '@/lib/static-params'
import { loadRuntimeThemeState } from '@/lib/theme-settings'

export const instant = false

export async function generateStaticParams() {
  return getPublicShellStaticParams({ market: STATIC_PARAMS_PLACEHOLDER })
}

export async function generateMetadata({ params }: PageProps<'/[locale]/event/[slug]/[market]'>): Promise<Metadata> {
  const { slug, market } = await params
  const locale = await getRootLocale()
  if (slug === STATIC_PARAMS_PLACEHOLDER || market === STATIC_PARAMS_PLACEHOLDER) {
    if (shouldBypassPublicShellPlaceholder(slug, market)) {
      return {}
    }
    notFound()
  }
  return await buildEventPageMetadata({
    eventSlug: slug,
    locale,
    marketSlug: market,
  })
}

async function CachedEventMarketPageContent({ slug, market }: { slug: string; market: string }) {
  'use cache'

  const locale = await getRootLocale()
  cacheTag(cacheTags.event(slug))

  const track = createEventPageReadTracker()
  const eventRoute = await track('event-route', () => getEventRouteBySlug(slug, market))
  if (!eventRoute) {
    cacheLife(getEventPageCacheLife())
    notFound()
  }
  if (isRedundantSettledUpDownMarket(eventRoute, market)) {
    cacheLife('max')
    permanentRedirect({ href: resolveEventPagePath(eventRoute), locale })
  }
  if (eventRoute.market_exists === false) {
    cacheLife(getEventPageCacheLife())
    notFound()
  }
  const canonicalPath = resolveEventMarketPath(eventRoute, market)
  const legacyPath = `/event/${eventRoute.slug}/${market}`
  if (canonicalPath !== legacyPath) {
    redirect({ href: canonicalPath, locale })
  }

  const [eventPageData, runtimeTheme] = await Promise.all([
    track('event-content', () => loadEventPagePublicContentData(slug, locale)),
    track('runtime-theme', loadRuntimeThemeState),
  ])

  if (!eventPageData) {
    cacheLife(getEventPageCacheLife())
    notFound()
  }
  if (!eventPageData.event.markets.some((candidate) => candidate.slug === market)) {
    cacheLife(getEventPageCacheLife())
    if (eventPageData.isDegraded) {
      throw new Error('Failed to validate event market')
    }
    notFound()
  }

  const cacheProfile = getEventPageCacheLife(eventPageData?.event, eventPageData?.isDegraded)
  cacheLife(cacheProfile)

  const faqItems = await buildTranslatedEventFaqItems({
    event: eventPageData.event,
    siteName: runtimeTheme.site.name,
    locale,
    includeMarketSnapshot: cacheProfile.revalidate !== Infinity,
  })

  return (
    <>
      <EventStructuredData
        event={eventPageData.event}
        pagePath={resolveEventMarketPath(eventPageData.event, market)}
        marketSlug={market}
        site={runtimeTheme.site}
        faqItems={faqItems}
      />
      <EventContent
        event={eventPageData.event}
        faqItems={faqItems}
        marketContextEnabled={eventPageData.marketContextEnabled}
        marketSlug={market}
        seriesEvents={eventPageData.seriesEvents}
        liveChartConfig={eventPageData.liveChartConfig}
        key={`is-bookmarked-${eventPageData.event.is_bookmarked}`}
      />
    </>
  )
}

export default async function EventMarketPage({ params }: PageProps<'/[locale]/event/[slug]/[market]'>) {
  const { slug, market } = await params
  if (slug === STATIC_PARAMS_PLACEHOLDER || market === STATIC_PARAMS_PLACEHOLDER) {
    if (shouldBypassPublicShellPlaceholder(slug, market)) {
      return null
    }
    notFound()
  }

  return <CachedEventMarketPageContent slug={slug} market={market} />
}
