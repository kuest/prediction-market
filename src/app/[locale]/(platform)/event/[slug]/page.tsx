import type { Metadata } from 'next'

import { cacheLife, cacheTag } from 'next/cache'
import { notFound } from 'next/navigation'

import EventContent from '@/app/[locale]/(platform)/event/[slug]/_components/EventContent'
import EventStructuredData from '@/components/seo/EventStructuredData'
import { redirect } from '@/i18n/navigation'
import { getRootLocale } from '@/i18n/root-locale'
import { cacheTags } from '@/lib/cache-tags'
import { buildTranslatedEventFaqItems } from '@/lib/event-faq-server'
import { buildEventPageMetadata } from '@/lib/event-open-graph'
import { getEventPageCacheLife } from '@/lib/event-page-cache'
import { getEventRouteBySlug, loadEventPagePublicContentData } from '@/lib/event-page-data'
import { createEventPageReadTracker } from '@/lib/event-page-read-tracker'
import { resolveEventBasePath, resolveEventPagePath } from '@/lib/events-routing'
import {
  getPublicShellStaticParams,
  shouldBypassPublicShellPlaceholder,
  STATIC_PARAMS_PLACEHOLDER,
} from '@/lib/static-params'
import { loadRuntimeThemeState } from '@/lib/theme-settings'

// Direct visits await URL data to deliver complete HTML without JavaScript.
// Intent-prefetched navigation is covered by the production instant() tests.
export const instant = false

export async function generateStaticParams() {
  return getPublicShellStaticParams({ slug: STATIC_PARAMS_PLACEHOLDER })
}

export async function generateMetadata({ params }: PageProps<'/[locale]/event/[slug]'>): Promise<Metadata> {
  const { slug } = await params
  const locale = await getRootLocale()
  if (slug === STATIC_PARAMS_PLACEHOLDER) {
    if (shouldBypassPublicShellPlaceholder(slug)) {
      return {}
    }
    notFound()
  }
  return await buildEventPageMetadata({
    eventSlug: slug,
    locale,
  })
}

async function CachedEventPageContent({ slug }: { slug: string }) {
  'use cache'

  const locale = await getRootLocale()
  cacheTag(cacheTags.event(slug))

  // Avoid a route lookup waterfall; missing events stop before external price hydration.
  const track = createEventPageReadTracker()
  const [eventPageData, runtimeTheme] = await Promise.all([
    track('event-content', () => loadEventPagePublicContentData(slug, locale)),
    track('runtime-theme', loadRuntimeThemeState),
    track('event-route', () => getEventRouteBySlug(slug)).then(function validateEventRoute(eventRoute) {
      if (!eventRoute) {
        notFound()
      }

      const sportsPath = resolveEventBasePath(eventRoute)
      if (sportsPath) {
        redirect({
          href: sportsPath,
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
        pagePath={resolveEventPagePath(eventPageData.event)}
        site={runtimeTheme.site}
        faqItems={faqItems}
      />
      <EventContent
        event={eventPageData.event}
        faqItems={faqItems}
        marketContextEnabled={eventPageData.marketContextEnabled}
        seriesEvents={eventPageData.seriesEvents}
        liveChartConfig={eventPageData.liveChartConfig}
        key={`is-bookmarked-${eventPageData.event.is_bookmarked}`}
      />
    </>
  )
}

export default async function EventPage({ params }: PageProps<'/[locale]/event/[slug]'>) {
  const { slug } = await params
  if (slug === STATIC_PARAMS_PLACEHOLDER) {
    if (shouldBypassPublicShellPlaceholder(slug)) {
      return null
    }
    notFound()
  }

  return <CachedEventPageContent slug={slug} />
}
