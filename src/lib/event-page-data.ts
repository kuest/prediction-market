import { cacheLife, cacheTag } from 'next/cache'

import type { SupportedLocale } from '@/i18n/locales'
import type { ThemeSiteIdentity } from '@/lib/theme-site-identity'
import type { Event, EventLiveChartConfig, EventSeriesEntry } from '@/types'

import { DEFAULT_LOCALE } from '@/i18n/locales'
import { loadMarketContextSettings } from '@/lib/ai/market-context-config'
import { cacheTags } from '@/lib/cache-tags'
import { EventRepository } from '@/lib/db/queries/event'
import { getEventPageCacheLife, isFinalEventPageStatus } from '@/lib/event-page-cache'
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
  const { data, error } = await EventRepository.getCanonicalEventSlugBySportsPath(sportSlug, eventSlug, leagueSlug)
  if (error || !data?.slug) {
    return null
  }

  return data.slug
}

async function getEventTitleBySlug(eventSlug: string, locale: SupportedLocale) {
  const { data } = await EventRepository.getEventTitleBySlug(eventSlug, locale)
  return data?.title ?? null
}

export async function getEventRouteBySlug(eventSlug: string) {
  const { data, error } = await EventRepository.getEventRouteBySlug(eventSlug)
  if (error || !data) {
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

  const [marketContextSettings, eventResult] = await Promise.all([
    loadMarketContextSettings(),
    EventRepository.getEventBySlug(eventSlug, '', locale, 'page'),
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

  let isDegraded = false
  const event = await resolveSportsEventGroupPayload(rawEvent, locale, {
    warningLabel: 'event page sports event group',
    onLoadError: () => {
      isDegraded = true
    },
  })

  const seriesSlug = event.series_slug?.trim()
  let liveChartConfig: EventLiveChartConfig | null = null
  if (seriesSlug && event.total_markets_count === 1) {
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

export async function loadEventPageShellData(eventSlug: string, locale: SupportedLocale): Promise<EventPageShellData> {
  const [route, title, runtimeTheme] = await Promise.all([
    getEventRouteBySlug(eventSlug),
    getEventTitleBySlug(eventSlug, locale),
    loadRuntimeThemeState(),
  ])

  return {
    route,
    title,
    site: runtimeTheme.site,
  }
}
