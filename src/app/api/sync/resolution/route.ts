import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { revalidateTag } from 'next/cache'

import { cacheTags } from '@/lib/cache-tags'
import {
  allowed_market_creators,
  conditions as conditionsTable,
  events as eventsTable,
  markets as marketsTable,
  subgraph_syncs,
} from '@/lib/db/schema'
import { db } from '@/lib/drizzle'
import { resolvePublicRuntimeEnv } from '@/lib/public-runtime-config.shared'
import {
  syncMissingOnChainResolvedPayouts,
  updateOutcomePayoutsFromResolutionPrice,
} from '@/lib/resolution-payout-sync'
import {
  buildCronErrorResponse,
  buildSyncAlreadyRunningResponse,
  handleCronRoute,
  tryAcquireSyncLock,
  updateSyncStatus,
} from '@/lib/sync/cron-route'
import {
  clearResolutionFinalization,
  reconcilePendingResolutionPayouts,
  recoverResolutionFinalization,
  stageResolutionFinalization,
} from '@/lib/sync/resolution-payout-reconciliation'

export const maxDuration = 300

const SYNC_TIME_LIMIT_MS = 250_000
const RESOLUTION_PAGE_SIZE = 200
const SAFETY_PERIOD_V4_SECONDS = 60 * 60
const SAFETY_PERIOD_NEGRISK_SECONDS = 60 * 60
const RESOLUTION_LIVENESS_DEFAULT_SECONDS = parseOptionalInt(process.env.RESOLUTION_LIVENESS_DEFAULT_SECONDS)
const RESOLUTION_UNPROPOSED_PRICE_SENTINEL = 69n
const RESOLUTION_PRICE_YES = 1000000000000000000n
const RESOLUTION_PRICE_INVALID = 500000000000000000n
const RESOLUTION_SYNC_STATE = {
  serviceName: 'resolution_sync',
  subgraphName: 'resolution',
} as const

function getResolutionSubgraphUrl() {
  return new URL('/resolution-subgraph', resolvePublicRuntimeEnv(process.env).subgraphsUrl).toString()
}

interface ResolutionCursor {
  lastUpdateTimestamp: number
  id: string
}

interface SubgraphResolution {
  id: string
  status: string
  flagged: boolean
  paused: boolean
  wasDisputed: boolean
  approved?: boolean | null
  lastUpdateTimestamp: string
  price: string | null
  liveness?: string | null
}

interface MarketContext {
  eventId: string | null
  negRisk: boolean
}

interface ResolutionLookupRow {
  condition_id: string
  event_id: string | null
  neg_risk: boolean | null
  question_id: string
  neg_risk_request_id: string | null
}

interface SyncStats {
  fetchedCount: number
  processedCount: number
  skippedCount: number
  errors: { questionId: string; error: string }[]
  timeLimitReached: boolean
}

interface ProcessResolutionResult {
  eventId: string | null
  changed: boolean
}

const RESOLUTION_PAGE_QUERY = `
  query ResolutionPage($authors: [Bytes!]!, $pageSize: Int!) {
    marketResolutions(
      first: $pageSize
      orderBy: lastUpdateTimestamp
      orderDirection: asc
      where: { author_in: $authors }
    ) {
      id
      status
      flagged
      paused
      wasDisputed
      approved
      lastUpdateTimestamp
      price
      liveness
    }
  }
`

const RESOLUTION_PAGE_SINCE_QUERY = `
  query ResolutionPage($authors: [Bytes!]!, $pageSize: Int!, $lastTimestamp: BigInt!, $lastId: ID!) {
    marketResolutions(
      first: $pageSize
      orderBy: lastUpdateTimestamp
      orderDirection: asc
      where: {
        and: [
          { author_in: $authors }
          {
            or: [
              { lastUpdateTimestamp_gt: $lastTimestamp }
              {
                and: [
                  { lastUpdateTimestamp: $lastTimestamp }
                  { id_gt: $lastId }
                ]
              }
            ]
          }
        ]
      }
    ) {
      id
      status
      flagged
      paused
      wasDisputed
      approved
      lastUpdateTimestamp
      price
      liveness
    }
  }
`

export async function GET(request: Request) {
  return handleCronRoute({
    request,
    jobName: 'resolution-sync',
    handler: async () => {
      const lockAcquired = await tryAcquireSyncLock(RESOLUTION_SYNC_STATE)
      if (!lockAcquired) {
        return buildSyncAlreadyRunningResponse()
      }

      const syncResult = await syncResolutions()

      await updateSyncStatus({
        ...RESOLUTION_SYNC_STATE,
        status: 'completed',
        errorMessage: null,
        totalProcessed: syncResult.processedCount,
      })

      return {
        success: true,
        fetched: syncResult.fetchedCount,
        processed: syncResult.processedCount,
        skipped: syncResult.skippedCount,
        errors: syncResult.errors.length,
        errorDetails: syncResult.errors,
        timeLimitReached: syncResult.timeLimitReached,
      }
    },
    onError: async (error) => {
      await updateSyncStatus({
        ...RESOLUTION_SYNC_STATE,
        status: 'error',
        errorMessage: error instanceof Error ? error.message : String(error),
      })

      return buildCronErrorResponse(error)
    },
  })
}

function parseOptionalInt(rawValue?: string): number | null {
  if (!rawValue) {
    return null
  }
  const parsed = Number.parseInt(rawValue, 10)
  return Number.isFinite(parsed) ? parsed : null
}

async function syncResolutions(): Promise<SyncStats> {
  const syncStartedAt = Date.now()
  await recoverResolutionFinalization(async (eventIds) => {
    await updateEventStatusesFromMarketsBatch(eventIds)
    await invalidateEventCaches(eventIds, { includeList: true })
  })
  const trackedAuthors = await loadTrackedResolutionAuthors()
  let cursor = await getLastResolutionCursor()

  let fetchedCount = 0
  let processedCount = 0
  let skippedCount = 0
  const errors: { questionId: string; error: string }[] = []
  let timeLimitReached = false
  while (trackedAuthors.length > 0 && Date.now() - syncStartedAt < SYNC_TIME_LIMIT_MS) {
    const page = await fetchResolutionPage(trackedAuthors, cursor)

    if (page.resolutions.length === 0) {
      break
    }

    fetchedCount += page.resolutions.length

    const resolutionIds = page.resolutions.map((resolution) => resolution.id.toLowerCase())
    const conditionIdByResolutionId = new Map<string, string>()
    const marketContextMap = new Map<string, MarketContext>()
    const resolutionTargets = await loadResolutionTargets(resolutionIds)
    for (const target of resolutionTargets) {
      const resolutionLookupId = getResolutionLookupId(target)
      if (!resolutionLookupId) {
        continue
      }

      conditionIdByResolutionId.set(resolutionLookupId, target.condition_id)
      marketContextMap.set(target.condition_id, {
        eventId: target.event_id ?? null,
        negRisk: Boolean(target.neg_risk),
      })
    }

    const markerId = await stageResolutionFinalization(
      [...marketContextMap.values()].flatMap((context) => (context.eventId ? [context.eventId] : [])),
    )
    let lastPersistableCursor: ResolutionCursor | null = null
    const eventIds = new Set<string>()
    let replayedEvent = false

    for (const resolution of page.resolutions) {
      if (Date.now() - syncStartedAt >= SYNC_TIME_LIMIT_MS) {
        timeLimitReached = true
        break
      }

      const lastUpdateTimestamp = Number(resolution.lastUpdateTimestamp)
      if (!isValidResolutionTimestamp(lastUpdateTimestamp) || !resolution.id) {
        throw new Error(`Invalid resolution cursor for ${resolution.id}: ${resolution.lastUpdateTimestamp}`)
      }

      const nextCursor = { lastUpdateTimestamp, id: resolution.id }
      const conditionId = conditionIdByResolutionId.get(resolution.id.toLowerCase())
      if (!conditionId) {
        skippedCount++
        lastPersistableCursor = nextCursor
        continue
      }
      if (resolution.status != null && typeof resolution.status !== 'string') {
        errors.push({ questionId: resolution.id, error: 'Invalid resolution status' })
        lastPersistableCursor = nextCursor
        continue
      }

      const marketContext = marketContextMap.get(conditionId) ?? { eventId: null, negRisk: false }
      const processResult = await processResolution(resolution, conditionId, marketContext)
      if (processResult.eventId) {
        eventIds.add(processResult.eventId)
        replayedEvent ||= !processResult.changed
      }
      processedCount++
      lastPersistableCursor = nextCursor
    }

    // A page is acknowledged only after its derived state and cache invalidations are complete.
    // Replayed rows still invalidate: the previous execution may have committed updates but stopped here.
    if (eventIds.size > 0) {
      const ids = [...eventIds]
      const changedEventIds = await updateEventStatusesFromMarketsBatch(ids)
      await invalidateEventCaches(ids, { includeList: replayedEvent || changedEventIds.length > 0 })
    }
    if (markerId) {
      await clearResolutionFinalization(markerId)
    }
    if (lastPersistableCursor) {
      await updateResolutionCursor(lastPersistableCursor)
      cursor = lastPersistableCursor
    }

    if (timeLimitReached || page.resolutions.length < RESOLUTION_PAGE_SIZE) {
      break
    }
  }

  await reconcilePendingResolutionPayouts(
    syncStartedAt + SYNC_TIME_LIMIT_MS,
    async (eventId) => {
      await updateEventStatusesFromMarketsBatch([eventId])
      await invalidateEventCaches([eventId], { includeList: true })
    },
    errors,
  )

  return {
    fetchedCount,
    processedCount,
    skippedCount,
    errors,
    timeLimitReached,
  }
}

async function loadTrackedResolutionAuthors(): Promise<string[]> {
  const rows = (await db.execute(
    sql`
      SELECT DISTINCT LOWER(${allowed_market_creators.wallet_address}) AS creator
      FROM ${allowed_market_creators}
      ORDER BY LOWER(${allowed_market_creators.wallet_address})
    `,
  )) as Array<{ creator?: string | null }>

  return rows.map((row) => normalizeResolutionId(row.creator)).filter((creator): creator is string => Boolean(creator))
}

async function loadResolutionTargets(resolutionIds: string[]): Promise<ResolutionLookupRow[]> {
  if (resolutionIds.length === 0) {
    return []
  }

  return await db
    .select({
      condition_id: marketsTable.condition_id,
      event_id: marketsTable.event_id,
      neg_risk: marketsTable.neg_risk,
      question_id: conditionsTable.question_id,
      neg_risk_request_id: marketsTable.neg_risk_request_id,
    })
    .from(marketsTable)
    .innerJoin(conditionsTable, eq(conditionsTable.id, marketsTable.condition_id))
    .where(
      or(inArray(conditionsTable.question_id, resolutionIds), inArray(marketsTable.neg_risk_request_id, resolutionIds)),
    )
}

function getResolutionLookupId(target: ResolutionLookupRow) {
  if (target.neg_risk) {
    return normalizeResolutionId(target.neg_risk_request_id)
  }

  return normalizeResolutionId(target.question_id)
}

function normalizeResolutionId(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase()
  return normalized || null
}

function isValidResolutionTimestamp(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && !Number.isNaN(new Date(value * 1000).getTime())
}

async function getLastResolutionCursor(): Promise<ResolutionCursor | null> {
  const rows = await db
    .select({
      cursor_updated_at: subgraph_syncs.cursor_updated_at,
      cursor_id: subgraph_syncs.cursor_id,
    })
    .from(subgraph_syncs)
    .where(and(eq(subgraph_syncs.service_name, 'resolution_sync'), eq(subgraph_syncs.subgraph_name, 'resolution')))
    .limit(1)

  const data = rows[0]

  if (data?.cursor_updated_at == null && !data?.cursor_id) {
    return null
  }

  const updatedAt = Number(data?.cursor_updated_at)

  if (data?.cursor_updated_at == null || !data.cursor_id || !isValidResolutionTimestamp(updatedAt)) {
    throw new Error('Invalid stored resolution cursor')
  }

  return {
    lastUpdateTimestamp: updatedAt,
    id: data.cursor_id,
  }
}

async function updateResolutionCursor(cursor: ResolutionCursor) {
  const cursorPayload = {
    cursor_updated_at: BigInt(cursor.lastUpdateTimestamp),
    cursor_id: cursor.id,
  }

  const updatedRows = await db
    .update(subgraph_syncs)
    .set(cursorPayload)
    .where(and(eq(subgraph_syncs.service_name, 'resolution_sync'), eq(subgraph_syncs.subgraph_name, 'resolution')))
    .returning({ id: subgraph_syncs.id })

  if (updatedRows.length === 0) {
    throw new Error('Failed to update resolution cursor: missing sync state row for resolution_sync/resolution')
  }
}

async function fetchResolutionPage(
  authors: string[],
  afterCursor: ResolutionCursor | null,
): Promise<{ resolutions: SubgraphResolution[] }> {
  if (authors.length === 0) {
    return { resolutions: [] }
  }

  const hasCursor = afterCursor != null
  const query = hasCursor ? RESOLUTION_PAGE_SINCE_QUERY : RESOLUTION_PAGE_QUERY
  const variables = hasCursor
    ? {
        authors,
        pageSize: RESOLUTION_PAGE_SIZE,
        lastTimestamp: afterCursor.lastUpdateTimestamp.toString(),
        lastId: afterCursor.id,
      }
    : {
        authors,
        pageSize: RESOLUTION_PAGE_SIZE,
      }

  const response = await fetch(getResolutionSubgraphUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({ query, variables }),
  })

  if (!response.ok) {
    throw new Error(`Resolution subgraph request failed: ${response.statusText}`)
  }

  const result = await response.json()

  if (result.errors) {
    throw new Error(`Resolution subgraph query error: ${result.errors[0].message}`)
  }

  const rawResolutions: SubgraphResolution[] = result.data.marketResolutions || []

  return {
    resolutions: rawResolutions.map((resolution) => ({
      ...resolution,
      flagged: normalizeBooleanField(resolution.flagged),
      paused: normalizeBooleanField(resolution.paused),
      wasDisputed: normalizeBooleanField(resolution.wasDisputed),
      approved: resolution.approved == null ? null : normalizeBooleanField(resolution.approved),
    })),
  }
}

function normalizeBooleanField(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true') {
      return true
    }
    if (normalized === 'false') {
      return false
    }
  }
  if (typeof value === 'number') {
    return value !== 0
  }
  return Boolean(value)
}

async function processResolution(
  resolution: SubgraphResolution,
  conditionId: string,
  marketContext: MarketContext,
): Promise<ProcessResolutionResult> {
  const lastUpdateTimestamp = Number(resolution.lastUpdateTimestamp)
  const lastUpdateIso = new Date(lastUpdateTimestamp * 1000).toISOString()
  const status = resolution.status?.toLowerCase() ?? 'posed'
  const isResolved = status === 'resolved'
  const resolutionPrice = normalizeResolutionPrice(resolution.price)
  const resolutionLivenessSeconds = normalizeResolutionLiveness(resolution.liveness)
  const deadlineAt = computeResolutionDeadline(
    status,
    resolution.flagged,
    lastUpdateTimestamp,
    resolutionLivenessSeconds,
    marketContext.negRisk,
  )
  const lastUpdateAt = new Date(lastUpdateIso)
  const deadlineAtDate = deadlineAt ? new Date(deadlineAt) : null
  const nextResolutionApproved = resolution.approved ?? null
  const nextResolutionDeadlineIso = deadlineAtDate?.toISOString() ?? null

  const existingConditionRows = await db
    .select({
      resolved: conditionsTable.resolved,
      resolution_status: conditionsTable.resolution_status,
      resolution_flagged: conditionsTable.resolution_flagged,
      resolution_paused: conditionsTable.resolution_paused,
      resolution_last_update: conditionsTable.resolution_last_update,
      resolution_price: conditionsTable.resolution_price,
      resolution_was_disputed: conditionsTable.resolution_was_disputed,
      resolution_approved: conditionsTable.resolution_approved,
      resolution_deadline_at: conditionsTable.resolution_deadline_at,
      resolution_liveness_seconds: conditionsTable.resolution_liveness_seconds,
    })
    .from(conditionsTable)
    .where(eq(conditionsTable.id, conditionId))
    .limit(1)
  const existingCondition = existingConditionRows[0]
  const nextResolutionPrice =
    resolutionPrice == null
      ? isResolved && existingCondition?.resolved
        ? (existingCondition.resolution_price ?? null)
        : null
      : String(resolutionPrice)
  const pricesMatch =
    nextResolutionPrice == null
      ? existingCondition?.resolution_price == null
      : existingCondition?.resolution_price != null &&
        Number(existingCondition.resolution_price) === Number(nextResolutionPrice)

  const conditionChanged =
    !existingCondition ||
    existingCondition.resolved !== isResolved ||
    (existingCondition.resolution_status ?? null) !== status ||
    (existingCondition.resolution_flagged ?? null) !== resolution.flagged ||
    (existingCondition.resolution_paused ?? null) !== resolution.paused ||
    (existingCondition.resolution_last_update?.toISOString() ?? null) !== lastUpdateAt.toISOString() ||
    !pricesMatch ||
    (existingCondition.resolution_was_disputed ?? null) !== resolution.wasDisputed ||
    (existingCondition.resolution_approved ?? null) !== nextResolutionApproved ||
    (existingCondition.resolution_deadline_at?.toISOString() ?? null) !== nextResolutionDeadlineIso ||
    (existingCondition.resolution_liveness_seconds ?? null) !== resolutionLivenessSeconds

  if (conditionChanged) {
    await db
      .update(conditionsTable)
      .set({
        resolved: isResolved,
        resolution_status: status,
        resolution_flagged: resolution.flagged,
        resolution_paused: resolution.paused,
        resolution_last_update: lastUpdateAt,
        resolution_price: nextResolutionPrice,
        resolution_was_disputed: resolution.wasDisputed,
        resolution_approved: nextResolutionApproved,
        resolution_deadline_at: deadlineAtDate,
        resolution_liveness_seconds: resolutionLivenessSeconds,
      })
      .where(eq(conditionsTable.id, conditionId))
  }

  const marketUpdate: Record<string, any> = isResolved
    ? {
        is_resolved: true,
        is_active: false,
      }
    : {
        is_resolved: false,
      }

  const marketWhere = isResolved
    ? and(
        eq(marketsTable.condition_id, conditionId),
        or(
          ne(marketsTable.is_resolved, true),
          isNull(marketsTable.is_resolved),
          ne(marketsTable.is_active, false),
          isNull(marketsTable.is_active),
        ),
      )
    : and(
        eq(marketsTable.condition_id, conditionId),
        or(ne(marketsTable.is_resolved, false), isNull(marketsTable.is_resolved)),
      )

  const changedMarketRows = await db
    .update(marketsTable)
    .set(marketUpdate)
    .where(marketWhere)
    .returning({ condition_id: marketsTable.condition_id })

  const marketChanged = changedMarketRows.length > 0
  let payoutsChanged = false

  if (isResolved && resolutionPrice != null) {
    payoutsChanged = await updateOutcomePayoutsFromResolutionPrice(conditionId, resolutionPrice)
  } else if (isResolved) {
    payoutsChanged = await syncMissingOnChainResolvedPayouts(conditionId)
  }

  return {
    eventId: marketContext.eventId ?? null,
    changed: conditionChanged || marketChanged || payoutsChanged,
  }
}

function computeResolutionDeadline(
  status: string,
  flagged: boolean,
  lastUpdateTimestamp: number,
  livenessSeconds: number | null,
  negRisk: boolean,
): string | null {
  if (status === 'resolved') {
    return null
  }

  if (flagged) {
    const safetyPeriod = negRisk ? SAFETY_PERIOD_NEGRISK_SECONDS : SAFETY_PERIOD_V4_SECONDS
    return new Date((lastUpdateTimestamp + safetyPeriod) * 1000).toISOString()
  }

  if (
    status === 'posed' ||
    status === 'proposed' ||
    status === 'reproposed' ||
    status === 'challenged' ||
    status === 'disputed'
  ) {
    const effectiveLiveness = livenessSeconds ?? RESOLUTION_LIVENESS_DEFAULT_SECONDS
    if (effectiveLiveness == null) {
      return null
    }

    return new Date((lastUpdateTimestamp + effectiveLiveness) * 1000).toISOString()
  }

  return null
}

function normalizeResolutionLiveness(rawValue: string | null | undefined): number | null {
  if (!rawValue) {
    return null
  }

  const parsed = Number.parseInt(rawValue, 10)
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null
  }

  return parsed
}

function normalizeResolutionPrice(rawValue: string | null): number | null {
  if (!rawValue) {
    return null
  }

  try {
    const value = BigInt(rawValue)
    if (value === RESOLUTION_UNPROPOSED_PRICE_SENTINEL) {
      return null
    }
    if (value < 0n) {
      return null
    }
    if (value === 0n) {
      return 0
    }
    if (value === RESOLUTION_PRICE_YES) {
      return 1
    }
    if (value === RESOLUTION_PRICE_INVALID) {
      return 0.5
    }
    return null
  } catch {
    return null
  }
}

async function updateEventStatusesFromMarketsBatch(eventIds: string[]) {
  const uniqueEventIds = Array.from(new Set(eventIds.filter(Boolean)))
  if (uniqueEventIds.length === 0) {
    return []
  }
  const failedUpdates: string[] = []
  const changedEventIds: string[] = []

  const [currentEvents, marketRows] = await Promise.all([
    db
      .select({
        id: eventsTable.id,
        slug: eventsTable.slug,
        status: eventsTable.status,
        resolved_at: eventsTable.resolved_at,
      })
      .from(eventsTable)
      .where(inArray(eventsTable.id, uniqueEventIds)),
    db
      .select({
        event_id: marketsTable.event_id,
        is_active: marketsTable.is_active,
        is_resolved: marketsTable.is_resolved,
      })
      .from(marketsTable)
      .where(inArray(marketsTable.event_id, uniqueEventIds)),
  ])

  const currentEventById = new Map((currentEvents ?? []).map((event) => [event.id, event]))
  const countsByEventId = new Map<string, { total: number; active: number; unresolved: number }>()

  for (const eventId of uniqueEventIds) {
    countsByEventId.set(eventId, { total: 0, active: 0, unresolved: 0 })
  }

  for (const market of marketRows) {
    const eventId = market.event_id
    if (!eventId || !countsByEventId.has(eventId)) {
      continue
    }

    const bucket = countsByEventId.get(eventId)!
    bucket.total += 1

    const isActiveMarket = market.is_active === true || (market.is_active == null && market.is_resolved === false)
    if (isActiveMarket) {
      bucket.active += 1
    }

    const isUnresolvedMarket = market.is_resolved === false || market.is_resolved == null
    if (isUnresolvedMarket) {
      bucket.unresolved += 1
    }
  }

  for (const eventId of uniqueEventIds) {
    const currentEvent = currentEventById.get(eventId)
    if (!currentEvent) {
      continue
    }

    const counts = countsByEventId.get(eventId) ?? { total: 0, active: 0, unresolved: 0 }
    const hasMarkets = counts.total > 0
    const hasActiveMarket = counts.active > 0
    const hasUnresolvedMarket = counts.unresolved > 0

    const nextStatus: 'draft' | 'active' | 'resolved' | 'archived' = !hasMarkets
      ? 'draft'
      : !hasUnresolvedMarket
        ? 'resolved'
        : hasActiveMarket
          ? 'active'
          : 'archived'

    const shouldSetResolvedAt = nextStatus === 'resolved' && currentEvent.resolved_at == null
    const resolvedAtUpdate = shouldSetResolvedAt
      ? new Date()
      : nextStatus === 'resolved'
        ? (currentEvent.resolved_at ?? null)
        : null

    const currentResolvedAtIso = currentEvent.resolved_at?.toISOString() ?? null
    const nextResolvedAtIso = resolvedAtUpdate?.toISOString() ?? null
    if (currentEvent.status === nextStatus && currentResolvedAtIso === nextResolvedAtIso) {
      continue
    }

    try {
      await db
        .update(eventsTable)
        .set({ status: nextStatus, resolved_at: resolvedAtUpdate })
        .where(eq(eventsTable.id, eventId))
      changedEventIds.push(eventId)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`Failed to update event status for ${eventId}:`, error)
      failedUpdates.push(`${eventId}: ${message}`)
    }
  }

  if (failedUpdates.length > 0) {
    const sample = failedUpdates.slice(0, 3).join('; ')
    throw new Error(`Failed to update ${failedUpdates.length} event status record(s). Example failures: ${sample}`)
  }

  return changedEventIds
}

async function invalidateEventCaches(eventIds: string[], options: { includeList?: boolean } = {}) {
  const uniqueEventIds = Array.from(new Set(eventIds.filter(Boolean)))
  const listTagInvalidated = options.includeList === true
  if (listTagInvalidated) {
    revalidateTag(cacheTags.eventsList, { expire: 0 })
    revalidateTag(cacheTags.homeFeaturedEvents, { expire: 0 })
    revalidateTag(cacheTags.mainTagCounts, { expire: 0 })
  }

  if (uniqueEventIds.length === 0) {
    return {
      listTagInvalidated,
      eventTagInvalidations: 0,
      seriesEventsTagInvalidations: 0,
      uniqueEventIdsCount: 0,
    }
  }

  const rows = await db
    .select({
      slug: eventsTable.slug,
      series_slug: eventsTable.series_slug,
    })
    .from(eventsTable)
    .where(inArray(eventsTable.id, uniqueEventIds))

  let eventTagInvalidations = 0
  let seriesEventsTagInvalidations = 0
  for (const row of rows) {
    if (row.slug) {
      revalidateTag(cacheTags.event(row.slug), { expire: 0 })
      eventTagInvalidations += 1
    }
    if (row.series_slug) {
      revalidateTag(cacheTags.seriesEvents(row.series_slug), { expire: 0 })
      seriesEventsTagInvalidations += 1
    }
  }

  return {
    listTagInvalidated,
    eventTagInvalidations,
    seriesEventsTagInvalidations,
    uniqueEventIdsCount: uniqueEventIds.length,
  }
}
