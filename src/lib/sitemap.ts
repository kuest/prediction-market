import type { MetadataRoute } from 'next'

import { and, desc, eq, exists, inArray, sql } from 'drizzle-orm'
import { cacheLife, cacheTag } from 'next/cache'

import type { SitemapRenderOptions, SitemapRouteEntry } from '@/lib/sitemap-partition'

import { loadEnabledLocales } from '@/i18n/locale-settings'
import { DEFAULT_LOCALE } from '@/i18n/locales'
import { cacheTags } from '@/lib/cache-tags'
import { hasDatabaseEnv } from '@/lib/db/env'
import { getSportsSlugResolverFromDb } from '@/lib/db/queries/sports-menu'
import { TagRepository } from '@/lib/db/queries/tag'
import { event_sports, event_tags, events, markets, tags } from '@/lib/db/schema/events/tables'
import { db } from '@/lib/drizzle'
import { buildPublicEventListVisibilityCondition } from '@/lib/event-visibility'
import {
  isRedundantSettledUpDownMarket,
  isSettledUpDownSeries,
  resolveEventMarketPath,
  resolveEventPagePath,
} from '@/lib/events-routing'
import { isDynamicHomeCategorySlug } from '@/lib/platform-routing'
import resolveSiteUrl from '@/lib/site-url'
import { getNextSitemapRefreshAt, getSitemapCacheLife } from '@/lib/sitemap-cache'
import { buildLocalizedSitemapEntries, partitionSitemapEntries } from '@/lib/sitemap-partition'
import { source } from '@/lib/source'
import { isSportsAuxiliaryEventSlug } from '@/lib/sports-event-slugs'
import { resolveCanonicalSportsSportSlug } from '@/lib/sports-slug-mapping'

const BASE_SITEMAP_ID = 'base'
const CATEGORIES_SITEMAP_ID = 'categories'
const DOCS_SITEMAP_ID = 'docs'
const PREDICTIONS_SITEMAP_PREFIX = 'predictions-'
const PREDICTIONS_SITEMAP_PATTERN = /^predictions-(\d{3,})$/
const ACTIVE_EVENTS_SITEMAP_PREFIX = 'events-active-'
const ACTIVE_EVENTS_SITEMAP_PATTERN = /^events-active-(\d{3,})$/
const CLOSED_EVENTS_SITEMAP_PREFIX = 'events-closed-'
const CLOSED_EVENTS_SITEMAP_PATTERN = /^events-closed-(\d{4}-\d{2})(?:-(\d{3,}))?$/
const BASE_PATHS = ['/', '/activity', '/leaderboard', '/mentions', '/portfolio', '/predictions', '/tos'] as const

interface DynamicEventSitemaps {
  active: SitemapRouteEntry[]
  closedByMonth: Record<string, SitemapRouteEntry[]>
}

interface EventSitemapChunks {
  active: SitemapRouteEntry[][]
  closedByMonth: Record<string, SitemapRouteEntry[][]>
}

interface SitemapIndexEntry {
  id: string
  lastmod?: string
}

interface ClosedSitemapId {
  monthKey: string
  chunkIndex: number
}

interface EventSitemapRow {
  slug: string
  status: string
  series_slug: string | null
  resolved_at: Date | null
  end_date: Date | null
  updated_at: Date
  has_esports_tag: boolean
  sports_sport_slug: string | null
  sports_league_slug: string | null
  sports_series_slug: string | null
  sports_event_slug: string | null
  sports_tags: unknown
  has_unresolved_markets: boolean
}

interface PredictionSitemapRow {
  event_slug: string
  market_slug: string
  status: string
  series_slug: string | null
  total_markets_count: number | null
  updated_at: Date
  has_esports_tag: boolean
  sports_sport_slug: string | null
  sports_league_slug: string | null
  sports_series_slug: string | null
  sports_event_slug: string | null
  sports_tags: unknown
}

interface DocsSitemapPage {
  url: string
}

function shouldIgnoreSportsSitemapSlug(slug: string | null | undefined) {
  return isSportsAuxiliaryEventSlug(slug)
}

function toOptionalStringArray(value: unknown) {
  if (!Array.isArray(value)) {
    return [] as string[]
  }

  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
}

function formatDateForSitemap(date: Date): string {
  return date.toISOString().slice(0, 10)
}

async function getSitemapSettings() {
  'use cache'
  const now = Date.now()
  const refreshAt = getNextSitemapRefreshAt(now)
  cacheLife(getSitemapCacheLife(refreshAt, now))
  cacheTag(cacheTags.sitemap)
  return {
    refreshAt,
    lastModified: formatDateForSitemap(new Date(now)),
    options: {
      siteUrl: resolveSiteUrl(process.env),
      locales: hasDatabaseEnv() ? await loadEnabledLocales() : [DEFAULT_LOCALE],
    } satisfies SitemapRenderOptions,
  }
}

async function getSitemapSnapshot() {
  const settings = await getSitemapSettings()
  const [categoryEntries, predictionChunks, activeEvents, closedEvents] = await Promise.all([
    getCategorySitemapEntries(),
    getPredictionSitemapChunks(settings.options, settings.refreshAt),
    getEventSitemapChunks(settings.options, settings.refreshAt, 'active'),
    getEventSitemapChunks(settings.options, settings.refreshAt, 'closed'),
  ])
  return {
    ...settings,
    categoryEntries,
    docsEntries: getDocsSitemapEntries(settings.lastModified),
    predictionChunks,
    eventChunks: { active: activeEvents.active, closedByMonth: closedEvents.closedByMonth },
  }
}

export async function getSitemapIndex() {
  'use cache'

  const snapshot = await getSitemapSnapshot()
  cacheLife(getSitemapCacheLife(snapshot.refreshAt))
  cacheTag(cacheTags.sitemap)
  const { categoryEntries, docsEntries, predictionChunks, eventChunks, lastModified: fallbackDate } = snapshot
  const entries: SitemapIndexEntry[] = [
    {
      id: BASE_SITEMAP_ID,
      lastmod: fallbackDate,
    },
    {
      id: DOCS_SITEMAP_ID,
      lastmod: getLatestLastModified(docsEntries, fallbackDate),
    },
    {
      id: CATEGORIES_SITEMAP_ID,
      lastmod: getLatestLastModified(categoryEntries, fallbackDate),
    },
  ]

  for (let index = 0; index < predictionChunks.length; index += 1) {
    const chunkEntries = predictionChunks[index] ?? []
    entries.push({
      id: formatPredictionSitemapId(index + 1),
      lastmod: getLatestLastModified(chunkEntries, fallbackDate),
    })
  }

  const activeChunks = eventChunks.active
  for (let index = 0; index < activeChunks.length; index += 1) {
    const chunkEntries = activeChunks[index] ?? []
    entries.push({
      id: formatActiveSitemapId(index + 1),
      lastmod: getLatestLastModified(chunkEntries, fallbackDate),
    })
  }

  const closedMonthKeys = Object.keys(eventChunks.closedByMonth).sort((a, b) => {
    if (a === b) {
      return 0
    }
    return a > b ? -1 : 1
  })
  for (const monthKey of closedMonthKeys) {
    const monthChunks = eventChunks.closedByMonth[monthKey] ?? []
    for (let index = 0; index < monthChunks.length; index += 1) {
      const chunkEntries = monthChunks[index] ?? []
      entries.push({
        id: formatClosedSitemapId(monthKey, index + 1),
        lastmod: getLatestLastModified(chunkEntries, fallbackDate),
      })
    }
  }

  return { siteUrl: snapshot.options.siteUrl, refreshAt: snapshot.refreshAt, entries }
}

export async function getSitemapEntries(id: string) {
  if (
    id !== BASE_SITEMAP_ID &&
    id !== DOCS_SITEMAP_ID &&
    id !== CATEGORIES_SITEMAP_ID &&
    !PREDICTIONS_SITEMAP_PATTERN.test(id) &&
    !ACTIVE_EVENTS_SITEMAP_PATTERN.test(id) &&
    !CLOSED_EVENTS_SITEMAP_PATTERN.test(id)
  ) {
    return null
  }

  const settings = await getSitemapSettings()
  const entries = await getSitemapRoutesById(id, settings)
  if (!entries) {
    return null
  }

  const urls: MetadataRoute.Sitemap = entries.flatMap((entry) => buildLocalizedSitemapEntries(entry, settings.options))
  return { urls, refreshAt: settings.refreshAt }
}

async function getSitemapRoutesById(id: string, settings: Awaited<ReturnType<typeof getSitemapSettings>>) {
  if (id === BASE_SITEMAP_ID) {
    return BASE_PATHS.map((path) => ({ path, lastModified: settings.lastModified }))
  }

  if (id === DOCS_SITEMAP_ID) {
    return getDocsSitemapEntries(settings.lastModified)
  }

  if (id === CATEGORIES_SITEMAP_ID) {
    return getCategorySitemapEntries()
  }

  const predictionChunkIndex = extractPredictionChunkIndex(id)
  if (predictionChunkIndex !== null && id === formatPredictionSitemapId(predictionChunkIndex)) {
    const chunks = await getPredictionSitemapChunks(settings.options, settings.refreshAt)
    return chunks[predictionChunkIndex - 1] ?? null
  }

  const activeChunkIndex = extractActiveChunkIndex(id)
  if (activeChunkIndex !== null && id === formatActiveSitemapId(activeChunkIndex)) {
    const chunks = await getEventSitemapChunks(settings.options, settings.refreshAt, 'active')
    return chunks.active[activeChunkIndex - 1] ?? null
  }

  const closedSitemapId = extractClosedSitemapId(id)
  if (closedSitemapId && id === formatClosedSitemapId(closedSitemapId.monthKey, closedSitemapId.chunkIndex)) {
    const chunks = await getEventSitemapChunks(settings.options, settings.refreshAt, 'closed')
    return chunks.closedByMonth[closedSitemapId.monthKey]?.[closedSitemapId.chunkIndex - 1] ?? null
  }

  return null
}

export function buildDocsSitemapEntries(pages: readonly DocsSitemapPage[], lastModified: string): SitemapRouteEntry[] {
  const docsPathMap = new Map<string, SitemapRouteEntry>()

  for (const page of pages) {
    const path = normalizeDocsSitemapPath(page.url)
    if (!path) {
      continue
    }

    docsPathMap.set(path, {
      path,
      lastModified,
    })
  }

  return Array.from(docsPathMap.values()).sort((a, b) => a.path.localeCompare(b.path))
}

function getDocsSitemapEntries(lastModified: string): SitemapRouteEntry[] {
  return buildDocsSitemapEntries(source.getPages(), lastModified)
}

function normalizeDocsSitemapPath(url: string): string | null {
  const normalizedUrl = url.trim()

  if (normalizedUrl === '/docs') {
    return normalizedUrl
  }

  if (!normalizedUrl.startsWith('/docs/')) {
    return null
  }

  return normalizedUrl.endsWith('/') ? normalizedUrl.slice(0, -1) : normalizedUrl
}

async function getCategorySitemapEntries(): Promise<SitemapRouteEntry[]> {
  'use cache'

  cacheTag(cacheTags.mainTags(DEFAULT_LOCALE))
  const fallbackDate = formatDateForSitemap(new Date())
  if (!hasDatabaseEnv()) {
    return []
  }

  try {
    const { data: mainTags } = await TagRepository.getMainTags(DEFAULT_LOCALE)
    const categoryPathMap = new Map<string, SitemapRouteEntry>()

    for (const tag of mainTags ?? []) {
      const categoryPath = resolveCategoryPath(tag.slug)
      if (!categoryPath) {
        continue
      }

      categoryPathMap.set(categoryPath, {
        path: categoryPath,
        lastModified: fallbackDate,
      })
    }

    return Array.from(categoryPathMap.values()).sort((a, b) => a.path.localeCompare(b.path))
  } catch {
    return []
  }
}

async function getPredictionSitemapChunks(
  options: SitemapRenderOptions,
  refreshAt: number,
): Promise<SitemapRouteEntry[][]> {
  'use cache'
  cacheLife(getSitemapCacheLife(refreshAt))
  cacheTag(cacheTags.sitemap)
  if (!hasDatabaseEnv()) {
    return []
  }

  try {
    const sportsSlugResolver = await getSportsSlugResolverFromDb()
    const hasEsportsTag = exists(
      db
        .select()
        .from(event_tags)
        .innerJoin(tags, eq(event_tags.tag_id, tags.id))
        .where(and(eq(event_tags.event_id, events.id), eq(tags.slug, 'esports'))),
    )
    const rows = await db
      .select({
        event_slug: events.slug,
        market_slug: markets.slug,
        status: events.status,
        series_slug: events.series_slug,
        total_markets_count: events.total_markets_count,
        updated_at: markets.updated_at,
        has_esports_tag: hasEsportsTag,
        sports_sport_slug: event_sports.sports_sport_slug,
        sports_league_slug: event_sports.sports_league_slug,
        sports_series_slug: event_sports.sports_series_slug,
        sports_event_slug: event_sports.sports_event_slug,
        sports_tags: event_sports.sports_tags,
      })
      .from(markets)
      .innerJoin(events, eq(events.id, markets.event_id))
      .leftJoin(event_sports, eq(event_sports.event_id, events.id))
      .where(
        and(
          inArray(events.status, ['active', 'resolved', 'archived']),
          eq(events.is_hidden, false),
          sql`TRIM(COALESCE(${markets.slug}, '')) <> ''`,
          buildPublicEventListVisibilityCondition(events.id),
        ),
      )
      .orderBy(desc(markets.updated_at))

    const marketPathMap = new Map<string, SitemapRouteEntry>()
    for (const row of rows as PredictionSitemapRow[]) {
      const sportsEventSlug = row.sports_event_slug?.trim() ?? null
      if (shouldIgnoreSportsSitemapSlug(sportsEventSlug)) {
        continue
      }

      const canonicalSportsSportSlug = resolveCanonicalSportsSportSlug(sportsSlugResolver, {
        sportsSportSlug: row.sports_sport_slug,
        sportsSeriesSlug: row.sports_series_slug,
        sportsTags: toOptionalStringArray(row.sports_tags),
      })

      const eventRoute = {
        slug: row.event_slug,
        status: row.status,
        series_slug: row.series_slug,
        total_markets_count: row.total_markets_count,
        tags: row.has_esports_tag ? [{ slug: 'esports' }] : undefined,
        sports_sport_slug: canonicalSportsSportSlug,
        sports_league_slug: row.sports_league_slug,
        sports_event_slug: row.sports_event_slug,
      }
      if (isRedundantSettledUpDownMarket(eventRoute, row.market_slug)) {
        continue
      }
      const marketPath = resolveEventMarketPath(eventRoute, row.market_slug)
      if (!marketPathMap.has(marketPath)) {
        marketPathMap.set(marketPath, {
          path: marketPath,
          lastModified: isSettledUpDownSeries(row) ? undefined : formatDateForSitemap(row.updated_at),
        })
      }
    }

    return partitionSitemapEntries(Array.from(marketPathMap.values()).sort(sortEntriesByLastModifiedDesc), options)
  } catch {
    return []
  }
}

async function getEventSitemapChunks(
  options: SitemapRenderOptions,
  refreshAt: number,
  scope: 'active' | 'closed',
): Promise<EventSitemapChunks> {
  'use cache'
  cacheLife(getSitemapCacheLife(refreshAt))
  cacheTag(cacheTags.sitemap)
  if (!hasDatabaseEnv()) {
    return {
      active: [],
      closedByMonth: {},
    }
  }

  try {
    const sportsSlugResolver = await getSportsSlugResolverFromDb()
    const hasEsportsTag = exists(
      db
        .select()
        .from(event_tags)
        .innerJoin(tags, eq(event_tags.tag_id, tags.id))
        .where(and(eq(event_tags.event_id, events.id), eq(tags.slug, 'esports'))),
    )
    const hasAnyMarkets = exists(
      db.select({ condition_id: markets.condition_id }).from(markets).where(eq(markets.event_id, events.id)),
    )
    const hasUnresolvedMarkets = exists(
      db
        .select({ condition_id: markets.condition_id })
        .from(markets)
        .where(and(eq(markets.event_id, events.id), eq(markets.is_resolved, false))),
    )

    const rows = await db
      .select({
        slug: events.slug,
        status: events.status,
        series_slug: events.series_slug,
        resolved_at: events.resolved_at,
        end_date: events.end_date,
        updated_at: events.updated_at,
        has_esports_tag: hasEsportsTag,
        sports_sport_slug: event_sports.sports_sport_slug,
        sports_league_slug: event_sports.sports_league_slug,
        sports_series_slug: event_sports.sports_series_slug,
        sports_event_slug: event_sports.sports_event_slug,
        sports_tags: event_sports.sports_tags,
        has_unresolved_markets: hasUnresolvedMarkets,
      })
      .from(events)
      .leftJoin(event_sports, eq(event_sports.event_id, events.id))
      .where(
        and(
          inArray(events.status, ['active', 'resolved', 'archived']),
          eq(events.is_hidden, false),
          scope === 'active'
            ? and(eq(events.status, 'active'), hasUnresolvedMarkets)
            : sql`(${events.status} IN ('resolved', 'archived') OR (${events.status} = 'active' AND NOT ${hasUnresolvedMarkets}))`,
          hasAnyMarkets,
          buildPublicEventListVisibilityCondition(events.id),
        ),
      )
      .orderBy(desc(events.updated_at))

    const { active, closedByMonth } = groupEventRowsBySitemap(rows as EventSitemapRow[], sportsSlugResolver)
    return {
      active: partitionSitemapEntries(active, options),
      closedByMonth: Object.fromEntries(
        Object.entries(closedByMonth).map(([month, entries]) => [month, partitionSitemapEntries(entries, options)]),
      ),
    }
  } catch {
    return {
      active: [],
      closedByMonth: {},
    }
  }
}

function groupEventRowsBySitemap(
  rows: EventSitemapRow[],
  sportsSlugResolver: Awaited<ReturnType<typeof getSportsSlugResolverFromDb>>,
): DynamicEventSitemaps {
  const activeMap = new Map<string, SitemapRouteEntry>()
  const closedByMonthMap = new Map<string, Map<string, SitemapRouteEntry>>()

  for (const row of rows) {
    const sportsEventSlug = row.sports_event_slug?.trim() ?? null
    if (shouldIgnoreSportsSitemapSlug(sportsEventSlug)) {
      continue
    }

    const canonicalSportsSportSlug = resolveCanonicalSportsSportSlug(sportsSlugResolver, {
      sportsSportSlug: row.sports_sport_slug,
      sportsSeriesSlug: row.sports_series_slug,
      sportsTags: toOptionalStringArray(row.sports_tags),
    })

    const eventPath = resolveEventPagePath({
      slug: row.slug,
      tags: row.has_esports_tag ? [{ slug: 'esports' }] : undefined,
      sports_sport_slug: canonicalSportsSportSlug,
      sports_league_slug: row.sports_league_slug,
      sports_event_slug: row.sports_event_slug,
    })
    const eventLastModified = isSettledUpDownSeries(row) ? undefined : formatDateForSitemap(row.updated_at)
    const eventEntry: SitemapRouteEntry = {
      path: eventPath,
      lastModified: eventLastModified,
    }
    const isClosed =
      row.status === 'resolved' ||
      row.status === 'archived' ||
      (row.status === 'active' && row.has_unresolved_markets === false)

    if (!isClosed) {
      if (!activeMap.has(eventPath)) {
        activeMap.set(eventPath, eventEntry)
      }
      continue
    }

    const closedReferenceDate = row.resolved_at ?? row.end_date ?? row.updated_at
    const monthKey = formatYearMonth(closedReferenceDate)
    const monthEntries = closedByMonthMap.get(monthKey) ?? new Map<string, SitemapRouteEntry>()
    if (!monthEntries.has(eventPath)) {
      monthEntries.set(eventPath, eventEntry)
    }
    closedByMonthMap.set(monthKey, monthEntries)
  }

  const activeEntries = Array.from(activeMap.values()).sort(sortEntriesByLastModifiedDesc)
  const closedByMonth: Record<string, SitemapRouteEntry[]> = {}

  for (const [monthKey, monthEntriesMap] of closedByMonthMap.entries()) {
    closedByMonth[monthKey] = Array.from(monthEntriesMap.values()).sort(sortEntriesByLastModifiedDesc)
  }

  return {
    active: activeEntries,
    closedByMonth,
  }
}

function formatYearMonth(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

function resolveCategoryPath(slug: string): string | null {
  const normalizedSlug = slug.trim().toLowerCase()

  if (normalizedSlug === 'sports') {
    return '/sports'
  }

  if (normalizedSlug === 'esports') {
    return '/esports'
  }

  if (isDynamicHomeCategorySlug(normalizedSlug)) {
    return `/${normalizedSlug}`
  }

  return null
}

function formatActiveSitemapId(index: number): string {
  const suffix = String(index).padStart(3, '0')
  return `${ACTIVE_EVENTS_SITEMAP_PREFIX}${suffix}`
}

function formatPredictionSitemapId(index: number): string {
  const suffix = String(index).padStart(3, '0')
  return `${PREDICTIONS_SITEMAP_PREFIX}${suffix}`
}

function formatClosedSitemapId(monthKey: string, index: number): string {
  // Keep the historical first URL valid when a month grows into multiple files.
  if (index === 1) {
    return `${CLOSED_EVENTS_SITEMAP_PREFIX}${monthKey}`
  }

  const suffix = String(index).padStart(3, '0')
  return `${CLOSED_EVENTS_SITEMAP_PREFIX}${monthKey}-${suffix}`
}

function extractPredictionChunkIndex(id: string): number | null {
  const match = id.match(PREDICTIONS_SITEMAP_PATTERN)
  if (!match) {
    return null
  }

  const parsed = Number(match[1])
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return null
  }

  return parsed
}

function extractActiveChunkIndex(id: string): number | null {
  const match = id.match(ACTIVE_EVENTS_SITEMAP_PATTERN)
  if (!match) {
    return null
  }

  const parsed = Number(match[1])
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return null
  }

  return parsed
}

function extractClosedSitemapId(id: string): ClosedSitemapId | null {
  const match = id.match(CLOSED_EVENTS_SITEMAP_PATTERN)
  if (!match) {
    return null
  }

  const monthKey = match[1]
  const chunkIndex = match[2] ? Number(match[2]) : 1
  if (!monthKey || !Number.isSafeInteger(chunkIndex) || chunkIndex < 1) {
    return null
  }

  return {
    monthKey,
    chunkIndex,
  }
}

function getLatestLastModified(entries: SitemapRouteEntry[], fallbackDate: string): string | undefined {
  if (entries.length === 0) {
    return fallbackDate
  }

  const dates = entries.flatMap((entry) => (entry.lastModified ? [entry.lastModified] : []))
  return dates.length === entries.length ? dates.sort().at(-1) : undefined
}

function sortEntriesByLastModifiedDesc(a: SitemapRouteEntry, b: SitemapRouteEntry): number {
  if (a.lastModified === b.lastModified) {
    return a.path.localeCompare(b.path)
  }
  return (a.lastModified ?? '') > (b.lastModified ?? '') ? -1 : 1
}
