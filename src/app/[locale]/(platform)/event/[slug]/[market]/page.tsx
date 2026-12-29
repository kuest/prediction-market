import type { Metadata } from 'next'

import { cacheLife, cacheTag } from 'next/cache'
import { notFound } from 'next/navigation'

import EventContent from '@/app/[locale]/(platform)/event/[slug]/_components/EventContent'
import EventStructuredData from '@/components/seo/EventStructuredData'
import { permanentRedirect, redirect } from '@/i18n/navigation'
import { getRootLocale } from '@/i18n/root-locale'
import { cacheTags } from '@/lib/cache-tags'
import { isEventAliasCandidate } from '@/lib/event-alias-redirect'
import { buildTranslatedEventFaqItems } from '@/lib/event-faq-server'
import { buildEventPageMetadata } from '@/lib/event-open-graph'
import { getEventPageCacheLife } from '@/lib/event-page-cache'
import { getEventRouteBySlug, loadEventPagePublicContentData } from '@/lib/event-page-data'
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

  const route = getEventRouteBySlug(slug)
  if (slug === market && !isEventAliasCandidate(slug)) {
    const eventRoute = await route
    if (!eventRoute) {
      notFound()
    }
    if (isRedundantSettledUpDownMarket(eventRoute, market)) {
      cacheLife('max')
      permanentRedirect({ href: resolveEventPagePath(eventRoute), locale })
    }
  }

  const [eventPageData, runtimeTheme] = await Promise.all([
    loadEventPagePublicContentData(slug, locale),
    loadRuntimeThemeState(),
    route.then(function validateEventRoute(eventRoute) {
      if (!eventRoute) {
        notFound()
      }

      const canonicalPath = resolveEventMarketPath(eventRoute, market)
      const legacyPath = `/event/${eventRoute.slug}/${market}`
      if (canonicalPath !== legacyPath) {
        redirect({
          href: canonicalPath,
          locale,
        })
      }
    }),
  ])

  const cacheProfile = getEventPageCacheLife(eventPageData?.event, eventPageData?.isDegraded)
  cacheLife(cacheProfile)
  if (!eventPageData) {
    notFound()
  }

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
