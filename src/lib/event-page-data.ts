import { cacheLife, cacheTag } from 'next/cache'

import type { SupportedLocale } from '@/i18n/locales'
import type { ThemeSiteIdentity } from '@/lib/theme-site-identity'
import type { Event, EventLiveChartConfig, EventSeriesEntry } from '@/types'

import { DEFAULT_LOCALE } from '@/i18n/locales'
import { loadMarketContextSettings } from '@/lib/ai/market-context-config'
import { cacheTags } from '@/lib/cache-tags'
import { EventRepository } from '@/lib/db/queries/event'
import { EVENT_NOT_FOUND, getEventPageCacheLife, isFinalEventPageStatus } from '@/lib/event-page-cache'
import { createEventPageReadTracker } from '@/lib/event-page-read-tracker'
import { resolveSportsEventGroupPayload } from '@/lib/sports-event-group'
import { loadRuntimeThemeState } from '@/lib/theme-settings'
import 'server-only'

export interface EventPageContentData {
  event: Event
  marketContextEnabled: boolean
  seriesEvents: EventSeriesEntry[]
  liveChartConfig: EventLiveChartConfig | null
  isDegraded?: boolean
}

export interface EventPageShellData {
  route: Awaited<ReturnType<typeof getEventRouteBySlug>>
  title: string | null
  site: ThemeSiteIdentity
}

export async function resolveCanonicalEventSlugFromSportsPath(
  sportSlug: string,
  eventSlug: string,
  leagueSlug?: string | null,
) {
  'use cache'
  cacheTag(cacheTags.eventsList, cacheTags.sportsMenuStructure)
  const { data, error } = await EventRepository.getCanonicalEventSlugBySportsPath(sportSlug, eventSlug, leagueSlug)
  if (error && error !== EVENT_NOT_FOUND) {
    throw new Error('Failed to resolve sports event route')
  }
  if (!data?.slug) {
    cacheLife(getEventPageCacheLife())
    return null
  }
  cacheTag(cacheTags.event(data.slug))
  cacheLife('max')
  return data.slug
}

export async function getEventRouteBySlug(eventSlug: string, marketSlug?: string) {
  const { data, error } = await EventRepository.getEventRouteBySlug(eventSlug, undefined, marketSlug)
  if (error && error !== EVENT_NOT_FOUND) {
    throw new Error('Failed to load event route')
  }
  if (!data) {
    return null
  }

  return data
}

export async function loadEventPagePublicContentData(
  eventSlug: string,
  locale: SupportedLocale,
): Promise<EventPageContentData | null> {
  'use cache'
  cacheTag(cacheTags.event(eventSlug))

  let isDegraded = false
  let liveChartLoadFailed = false
  const track = createEventPageReadTracker()
  const [marketContextSettings, eventResult] = await Promise.all([
    track('market-context-settings', loadMarketContextSettings),
    track('event-content', async () => {
      const result = await EventRepository.getEventBySlug(eventSlug, '', locale, 'page', () => {
        isDegraded = true
        liveChartLoadFailed = true
      })
      if (result.error && result.error !== EVENT_NOT_FOUND) {
        throw new Error('Failed to load event content')
      }
      return result
    }),
  ])

  const marketContextEnabled = marketContextSettings.enabled && Boolean(marketContextSettings.apiKey)

  const { data: rawEvent, error } = eventResult
  if (error || !rawEvent) {
    cacheLife(getEventPageCacheLife())
    return null
  }

  if (locale !== DEFAULT_LOCALE) {
    cacheTag(cacheTags.eventTranslation(rawEvent.id, locale))
  }

  const event = await resolveSportsEventGroupPayload(rawEvent, locale, {
    warningLabel: 'event page sports event group',
    onLoadError: () => {
      isDegraded = true
    },
  })

  const seriesSlug = event.series_slug?.trim()
  let liveChartConfig: EventLiveChartConfig | null = null
  if (
    seriesSlug &&
    event.total_markets_count === 1 &&
    (!liveChartLoadFailed || seriesSlug !== rawEvent.series_slug?.trim())
  ) {
    try {
      const config = await EventRepository.getLiveChartConfigBySeriesSlug(
        seriesSlug,
        isFinalEventPageStatus(rawEvent.status),
      )
      if (config.error) {
        isDegraded = true
      } else {
        liveChartConfig = config.data ?? null
      }
    } catch (error) {
      isDegraded = true
      console.warn('Failed to load event live chart config:', seriesSlug, error)
    }
  }

  cacheLife(getEventPageCacheLife(event, isDegraded))
  return {
    event,
    marketContextEnabled,
    seriesEvents: seriesSlug
      ? [
          {
            id: event.id,
            slug: event.slug,
            status: event.status,
            end_date: event.end_date,
            resolved_at: event.resolved_at ?? null,
            created_at: event.created_at,
            resolved_direction: null,
          },
        ]
      : [],
    liveChartConfig,
    isDegraded,
  }
}

export async function loadEventPageShellData(
  eventSlug: string,
  locale: SupportedLocale,
  marketSlug?: string,
): Promise<EventPageShellData> {
  const track = createEventPageReadTracker()
  const [route, runtimeTheme] = await Promise.all([
    track('event-route', () => getEventRouteBySlug(eventSlug, marketSlug)),
    track('runtime-theme', loadRuntimeThemeState),
  ])

  let title = route?.title ?? null
  if (route && locale !== DEFAULT_LOCALE) {
    const localized = await EventRepository.getLocalizedEventTitleById(
      route.id,
      eventSlug,
      locale,
      isFinalEventPageStatus(route.status),
    )
    if (localized.error) {
      throw new Error('Failed to load event title')
    }
    title = localized.data ?? title
  }

  return {
    route,
    title,
    site: runtimeTheme.site,
  }
}
