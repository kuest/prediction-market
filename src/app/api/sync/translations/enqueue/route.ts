import { and, asc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm'
import { createHash } from 'node:crypto'

import type { NonDefaultLocale } from '@/i18n/locales'
import type {
  EventRulesTranslationJobPayload,
  EventTranslationJobPayload,
  TagTranslationJobPayload,
} from '@/lib/translations/jobs'

import {
  getAutomaticTranslationsEnabledFromSettings,
  getEnabledLocalesInOrderFromSettings,
  getRulesTranslationsEnabledFromSettings,
} from '@/i18n/locale-settings'
import { parseOpenRouterProviderSettings } from '@/lib/ai/market-context-config'
import { SettingsRepository } from '@/lib/db/queries/settings'
import {
  event_translations as eventTranslationsTable,
  events as eventsTable,
  jobs as jobsTable,
  settings as settingsTable,
  tag_translations as tagTranslationsTable,
  tags as tagsTable,
} from '@/lib/db/schema'
import { db } from '@/lib/drizzle'
import { buildCronJsonResponse, handleCronRoute } from '@/lib/sync/cron-route'
import { resolveDeterministicTranslation, resolveTranslationSourceFingerprint } from '@/lib/translations/batch'
import { invalidateEventTranslations } from '@/lib/translations/cache'
import {
  isNonDefaultLocale,
  parseEventJobPayload,
  parseEventRulesJobPayload,
  parseTagJobPayload,
} from '@/lib/translations/jobs'

export const maxDuration = 30

const ENQUEUE_TIME_LIMIT_MS = 20_000
const DETERMINISTIC_TIME_LIMIT_MS = 8_000
const DETERMINISTIC_SCAN_ROW_LIMIT = 500
const DISCOVERY_SCAN_PAGE_SIZE = 100
const DISCOVERY_SCAN_ROW_LIMIT = 500
const DISCOVERY_CURSOR_GROUP = 'translation_discovery'
const DISCOVERY_CURSOR_KEYS = ['deterministic', 'event-title', 'tag-name', 'event-rules'] as const
type DiscoveryCursorKey = (typeof DISCOVERY_CURSOR_KEYS)[number]
const DISCOVERY_ENQUEUE_TARGET = 120
const JOB_UPSERT_BATCH_SIZE = 100
const DEFAULT_MAX_ATTEMPTS = 5
const EVENT_TITLE_TRANSLATION_JOB_TYPE = 'translate_event_title'
const EVENT_RULES_TRANSLATION_JOB_TYPE = 'translate_event_rules'
const TAG_NAME_TRANSLATION_JOB_TYPE = 'translate_tag_name'
const TRANSLATION_JOB_TYPES = [
  EVENT_TITLE_TRANSLATION_JOB_TYPE,
  EVENT_RULES_TRANSLATION_JOB_TYPE,
  TAG_NAME_TRANSLATION_JOB_TYPE,
] as const

type TranslationJobType = (typeof TRANSLATION_JOB_TYPES)[number]

interface TranslationJobRow {
  id: string
  job_type: string
  dedupe_key: string
  payload: unknown
  status: 'pending' | 'processing' | 'completed' | 'failed'
  attempts: number
  max_attempts: number
  available_at: string | Date
}

interface JobUpsertRow {
  job_type: TranslationJobType
  dedupe_key: string
  payload: EventTranslationJobPayload | EventRulesTranslationJobPayload | TagTranslationJobPayload
  status: 'pending'
  attempts: number
  max_attempts: number
  available_at: string
  reserved_at: null
  last_error: null
}

interface ExistingDiscoveryJobRow {
  job_type: string
  dedupe_key: string
  status: TranslationJobRow['status']
  payload: unknown
}

interface EventSourceRow {
  cursor: string
  id: string
  title: string
}

interface EventRulesSourceRow {
  cursor: string
  id: string
  rules: string
}

interface TagSourceRow {
  id: number
  name: string
}

interface EventTranslationMetaRow {
  event_id: string
  locale: string
  source_hash: string | null
  is_manual: boolean | null
}

interface EventRulesTranslationMetaRow {
  event_id: string
  locale: string
  rules_source_hash: string | null
  rules_is_manual: boolean | null
}

interface TagTranslationMetaRow {
  tag_id: number
  locale: string
  source_hash: string | null
  is_manual: boolean | null
}

interface TranslationMeta {
  source_hash: string | null
  is_manual: boolean
}

interface TranslationDiscoveryPage<TSource> {
  rawCount: number
  lastId: string | null
  sourceRows: TSource[]
}

interface BuildTranslationJobRowInput<TSource> {
  sourceRow: TSource
  locale: NonDefaultLocale
  dedupeKey: string
  sourceHash: string
  providerSignature: string
  availableAt: string
}

interface DiscoveryCursor {
  key: DiscoveryCursorKey
  original: string | null
  after: string | null
  eventIds: string[] | null
  scanned: number
  exhausted: boolean
}

interface TranslationDiscoveryConfig<TSource> {
  cursor: DiscoveryCursor
  loadSourcePage: (after: string | null, eventIds: string[] | null) => Promise<TranslationDiscoveryPage<TSource>>
  loadTranslationMetaMap: (sourceRows: TSource[], locales: NonDefaultLocale[]) => Promise<Map<string, TranslationMeta>>
  getSourceId: (sourceRow: TSource) => string | number
  getSourceCursor?: (sourceRow: TSource) => string
  getSourceText: (sourceRow: TSource) => string
  getSourceHash?: (sourceText: string, locale: NonDefaultLocale) => string
  buildJobRow: (input: BuildTranslationJobRowInput<TSource>) => JobUpsertRow
}

interface DeterministicEventTranslationRow {
  event_id: string
  locale: NonDefaultLocale
  title: string
  source_hash: string
  is_manual: false
}

interface TranslationEnqueueStats {
  completedDeterministicEventTranslations: number
  enqueuedEventJobs: number
  enqueuedTagJobs: number
  enqueuedEventRulesJobs: number
  timeLimitReached: boolean
}

export async function GET(request: Request) {
  const stats: TranslationEnqueueStats = {
    completedDeterministicEventTranslations: 0,
    enqueuedEventJobs: 0,
    enqueuedTagJobs: 0,
    enqueuedEventRulesJobs: 0,
    timeLimitReached: false,
  }

  return handleCronRoute({
    request,
    jobName: 'translation-enqueue',
    handler: async () => {
      const { data, error } = await SettingsRepository.getSettings()
      if (error) {
        throw new Error('Unable to load translation settings.')
      }
      const settings = data ?? undefined
      const openRouterSettings = parseOpenRouterProviderSettings(settings)
      const automaticTranslationsEnabled = getAutomaticTranslationsEnabledFromSettings(settings)
      const rulesTranslationsEnabled = getRulesTranslationsEnabledFromSettings(settings)
      const enabledLocales = getEnabledLocalesInOrderFromSettings(settings)
      const enabledTranslationLocales = enabledLocales.filter(isNonDefaultLocale)

      if (!automaticTranslationsEnabled && !rulesTranslationsEnabled) {
        return {
          success: true,
          skipped: true,
          reason: 'Automatic translations are disabled in Locale Settings.',
          ...stats,
        }
      }

      if (enabledTranslationLocales.length === 0) {
        return {
          success: true,
          skipped: true,
          reason: 'No non-default locales are enabled in Locale Settings.',
          ...stats,
        }
      }

      const startedAt = Date.now()
      const targetEventIds = parseTargetEventIds(request.url)
      const cursors = await loadDiscoveryCursors(targetEventIds)
      if (automaticTranslationsEnabled) {
        stats.completedDeterministicEventTranslations = await syncDeterministicEventTranslations(
          startedAt,
          enabledTranslationLocales,
          cursors.deterministic,
        )
        await persistDiscoveryCursor(cursors.deterministic)
      }
      stats.timeLimitReached = isTimeLimitReached(startedAt)

      if (!openRouterSettings.configured || !openRouterSettings.apiKey) {
        return {
          success: true,
          skippedProvider: true,
          reason: 'OpenRouter is not configured.',
          ...stats,
        }
      }

      const providerSignature = buildProviderSignature(openRouterSettings.translationModel || openRouterSettings.model)
      const discovery = await enqueueMissingOrOutdatedTranslationJobs(
        startedAt,
        enabledTranslationLocales,
        providerSignature,
        automaticTranslationsEnabled,
        rulesTranslationsEnabled,
        cursors,
      )
      await Promise.all([
        persistDiscoveryCursor(cursors['event-title']),
        persistDiscoveryCursor(cursors['tag-name']),
        persistDiscoveryCursor(cursors['event-rules']),
      ])

      stats.enqueuedEventJobs = discovery.enqueuedEventJobs
      stats.enqueuedTagJobs = discovery.enqueuedTagJobs
      stats.enqueuedEventRulesJobs = discovery.enqueuedEventRulesJobs
      stats.timeLimitReached = isTimeLimitReached(startedAt)

      return {
        success: true,
        ...stats,
      }
    },
    onError: (error) =>
      buildCronJsonResponse(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          ...stats,
        },
        500,
      ),
  })
}

function buildSourceHash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function isTimeLimitReached(startedAtMs: number) {
  return Date.now() - startedAtMs >= ENQUEUE_TIME_LIMIT_MS
}

function isDeterministicLimitReached(startedAtMs: number, scannedRows: number) {
  return Date.now() - startedAtMs >= DETERMINISTIC_TIME_LIMIT_MS || scannedRows >= DETERMINISTIC_SCAN_ROW_LIMIT
}

function buildProviderSignature(model: string | undefined) {
  return `openrouter:${model?.trim() || 'automatic'}`
}

function buildJobConflictKey(jobType: string, dedupeKey: string) {
  return `${jobType}:${dedupeKey}`
}

function getSourceHashFromUpsertPayload(payload: JobUpsertRow['payload']) {
  return typeof payload.source_hash === 'string' ? payload.source_hash : null
}

function getProviderSignatureFromUpsertPayload(payload: JobUpsertRow['payload']) {
  return typeof payload.provider_signature === 'string' ? payload.provider_signature : null
}

function getSourceHashFromStoredJobPayload(job: Pick<TranslationJobRow, 'job_type' | 'payload' | 'dedupe_key'>) {
  try {
    if (job.job_type === EVENT_TITLE_TRANSLATION_JOB_TYPE) {
      const parsed = parseEventJobPayload(job.payload, job.dedupe_key)
      return parsed.source_hash ?? null
    }

    if (job.job_type === EVENT_RULES_TRANSLATION_JOB_TYPE) {
      const parsed = parseEventRulesJobPayload(job.payload, job.dedupe_key)
      return parsed.source_hash ?? null
    }

    if (job.job_type === TAG_NAME_TRANSLATION_JOB_TYPE) {
      const parsed = parseTagJobPayload(job.payload, job.dedupe_key)
      return parsed.source_hash ?? null
    }
  } catch {
    // Treat malformed payload as unknown hash.
  }

  return null
}

function getProviderSignatureFromStoredJobPayload(job: Pick<TranslationJobRow, 'job_type' | 'payload' | 'dedupe_key'>) {
  try {
    if (job.job_type === EVENT_TITLE_TRANSLATION_JOB_TYPE) {
      const parsed = parseEventJobPayload(job.payload, job.dedupe_key)
      return parsed.provider_signature ?? null
    }

    if (job.job_type === EVENT_RULES_TRANSLATION_JOB_TYPE) {
      const parsed = parseEventRulesJobPayload(job.payload, job.dedupe_key)
      return parsed.provider_signature ?? null
    }

    if (job.job_type === TAG_NAME_TRANSLATION_JOB_TYPE) {
      const parsed = parseTagJobPayload(job.payload, job.dedupe_key)
      return parsed.provider_signature ?? null
    }
  } catch {
    // Treat malformed payload as unknown provider signature.
  }

  return null
}

function shouldUpsertDiscoveryRow(existing: ExistingDiscoveryJobRow | undefined, next: JobUpsertRow) {
  if (!existing) {
    return true
  }

  if (existing.status === 'pending' || existing.status === 'processing') {
    return false
  }

  if (existing.status === 'completed') {
    return true
  }

  if (existing.status === 'failed') {
    const existingSourceHash = getSourceHashFromStoredJobPayload(existing)
    const nextSourceHash = getSourceHashFromUpsertPayload(next.payload)

    if (!existingSourceHash || !nextSourceHash) {
      return true
    }

    if (existingSourceHash !== nextSourceHash) {
      return true
    }

    return getProviderSignatureFromStoredJobPayload(existing) !== getProviderSignatureFromUpsertPayload(next.payload)
  }

  return true
}

async function upsertJobs(rows: JobUpsertRow[]) {
  let persistedRows = 0

  for (let index = 0; index < rows.length; index += JOB_UPSERT_BATCH_SIZE) {
    const chunk = rows.slice(index, index + JOB_UPSERT_BATCH_SIZE)
    const dedupeKeys = [...new Set(chunk.map((row) => row.dedupe_key))]

    const existingRows = await db
      .select({
        job_type: jobsTable.job_type,
        dedupe_key: jobsTable.dedupe_key,
        status: jobsTable.status,
        payload: jobsTable.payload,
      })
      .from(jobsTable)
      .where(and(inArray(jobsTable.job_type, [...TRANSLATION_JOB_TYPES]), inArray(jobsTable.dedupe_key, dedupeKeys)))

    const existingMap = new Map<string, ExistingDiscoveryJobRow>()
    for (const existing of existingRows as ExistingDiscoveryJobRow[]) {
      existingMap.set(buildJobConflictKey(existing.job_type, existing.dedupe_key), existing)
    }

    const rowsToUpsert = chunk.filter((row) => {
      const key = buildJobConflictKey(row.job_type, row.dedupe_key)
      return shouldUpsertDiscoveryRow(existingMap.get(key), row)
    })

    if (rowsToUpsert.length === 0) {
      continue
    }

    const affectedRows = await db
      .insert(jobsTable)
      .values(
        rowsToUpsert.map((row) => ({
          ...row,
          payload: row.payload,
          available_at: new Date(row.available_at),
        })),
      )
      .onConflictDoUpdate({
        target: [jobsTable.job_type, jobsTable.dedupe_key],
        set: {
          payload: sql`excluded.payload`,
          status: sql`excluded.status`,
          attempts: sql`excluded.attempts`,
          max_attempts: sql`excluded.max_attempts`,
          available_at: sql`excluded.available_at`,
          reserved_at: sql`excluded.reserved_at`,
          last_error: sql`excluded.last_error`,
        },
        setWhere: sql`${jobsTable.status} NOT IN ('pending', 'processing')`,
      })
      .returning({ id: jobsTable.id })

    persistedRows += affectedRows.length
  }

  return persistedRows
}

function buildEventTranslationMetaMap(rows: EventTranslationMetaRow[]): Map<string, TranslationMeta> {
  const map = new Map<string, TranslationMeta>()

  for (const row of rows) {
    if (!isNonDefaultLocale(row.locale)) {
      continue
    }

    map.set(`${row.event_id}:${row.locale}`, {
      source_hash: typeof row.source_hash === 'string' ? row.source_hash : null,
      is_manual: Boolean(row.is_manual),
    })
  }

  return map
}

function buildTagTranslationMetaMap(rows: TagTranslationMetaRow[]): Map<string, TranslationMeta> {
  const map = new Map<string, TranslationMeta>()

  for (const row of rows) {
    if (!isNonDefaultLocale(row.locale)) {
      continue
    }

    map.set(`${row.tag_id}:${row.locale}`, {
      source_hash: typeof row.source_hash === 'string' ? row.source_hash : null,
      is_manual: Boolean(row.is_manual),
    })
  }

  return map
}

async function upsertDeterministicEventTranslations(rows: DeterministicEventTranslationRow[]) {
  let completed = 0

  for (let index = 0; index < rows.length; index += JOB_UPSERT_BATCH_SIZE) {
    const affectedRows = await db
      .insert(eventTranslationsTable)
      .values(rows.slice(index, index + JOB_UPSERT_BATCH_SIZE))
      .onConflictDoUpdate({
        target: [eventTranslationsTable.event_id, eventTranslationsTable.locale],
        set: {
          title: sql`excluded.title`,
          source_hash: sql`excluded.source_hash`,
          is_manual: false,
        },
        setWhere: eq(eventTranslationsTable.is_manual, false),
      })
      .returning({ event_id: eventTranslationsTable.event_id, locale: eventTranslationsTable.locale })

    invalidateEventTranslations(affectedRows)
    completed += affectedRows.length
  }

  return completed
}

function parseTargetEventIds(url: string): string[] | null {
  const raw = new URL(url).searchParams.get('event_ids')
  if (!raw) {
    return null
  }
  return [...new Set(raw.split(',').filter((id) => /^[A-Za-z0-9]{26}$/.test(id)))].slice(0, 100)
}

async function loadDiscoveryCursors(eventIds: string[] | null): Promise<Record<DiscoveryCursorKey, DiscoveryCursor>> {
  const rows =
    eventIds === null
      ? await db
          .select({ key: settingsTable.key, value: settingsTable.value })
          .from(settingsTable)
          .where(
            and(
              eq(settingsTable.group, DISCOVERY_CURSOR_GROUP),
              inArray(settingsTable.key, [...DISCOVERY_CURSOR_KEYS]),
            ),
          )
      : []
  const values = new Map(rows.map((row) => [row.key, row.value]))
  return Object.fromEntries(
    DISCOVERY_CURSOR_KEYS.map((key) => [
      key,
      {
        key,
        original: values.get(key) ?? null,
        after:
          key === 'tag-name' ? values.get(key) || null : decodeEventCursor(values.get(key)) ? values.get(key)! : null,
        eventIds,
        scanned: 0,
        exhausted: key === 'tag-name' && eventIds !== null,
      },
    ]),
  ) as Record<DiscoveryCursorKey, DiscoveryCursor>
}

async function persistDiscoveryCursor(cursor: DiscoveryCursor) {
  const value = cursor.after ?? ''
  if (cursor.eventIds !== null || value === (cursor.original ?? '')) {
    return
  }

  if (cursor.original === null) {
    await db
      .insert(settingsTable)
      .values({ group: DISCOVERY_CURSOR_GROUP, key: cursor.key, value })
      .onConflictDoNothing({ target: [settingsTable.group, settingsTable.key] })
    return
  }

  await db
    .update(settingsTable)
    .set({ value })
    .where(
      and(
        eq(settingsTable.group, DISCOVERY_CURSOR_GROUP),
        eq(settingsTable.key, cursor.key),
        eq(settingsTable.value, cursor.original),
      ),
    )
}

function advanceDiscoveryCursor(cursor: DiscoveryCursor, page: TranslationDiscoveryPage<unknown>) {
  if (page.rawCount < DISCOVERY_SCAN_PAGE_SIZE) {
    cursor.after = null
    cursor.exhausted = true
  } else {
    cursor.after = page.lastId
  }
}

async function syncDeterministicEventTranslations(
  startedAtMs: number,
  locales: NonDefaultLocale[],
  cursor: DiscoveryCursor,
) {
  let completed = 0

  while (!cursor.exhausted && !isDeterministicLimitReached(startedAtMs, cursor.scanned)) {
    const page = await loadEventSourcePage(cursor.after, cursor.eventIds)
    cursor.scanned += page.rawCount
    if (page.rawCount === 0) {
      advanceDiscoveryCursor(cursor, page)
      break
    }

    const metaMap =
      page.sourceRows.length > 0
        ? await loadEventTranslationMetaMap(page.sourceRows, locales)
        : new Map<string, TranslationMeta>()
    const rows: DeterministicEventTranslationRow[] = []

    for (const sourceRow of page.sourceRows) {
      for (const locale of locales) {
        const title = resolveDeterministicTranslation({
          locale,
          sourceLabel: 'event title',
          sourceText: sourceRow.title,
        })
        if (!title) {
          continue
        }

        const sourceHash = buildSourceHash(
          resolveTranslationSourceFingerprint({
            locale,
            sourceLabel: 'event title',
            sourceText: sourceRow.title,
          }),
        )
        const existing = metaMap.get(`${sourceRow.id}:${locale}`)
        if (existing?.is_manual || existing?.source_hash === sourceHash) {
          continue
        }

        rows.push({
          event_id: sourceRow.id,
          locale,
          title,
          source_hash: sourceHash,
          is_manual: false,
        })
      }
    }

    completed += await upsertDeterministicEventTranslations(rows)

    advanceDiscoveryCursor(cursor, page)
  }

  return completed
}

async function enqueueEventDiscoveryJobs(
  startedAtMs: number,
  maxJobs: number,
  locales: NonDefaultLocale[],
  providerSignature: string,
  cursor: DiscoveryCursor,
): Promise<number> {
  return enqueueTranslationDiscoveryJobs(startedAtMs, maxJobs, locales, providerSignature, {
    cursor,
    loadSourcePage: loadEventSourcePage,
    loadTranslationMetaMap: loadEventTranslationMetaMap,
    getSourceId: (sourceRow) => sourceRow.id,
    getSourceCursor: (sourceRow) => sourceRow.cursor,
    getSourceText: (sourceRow) => sourceRow.title,
    getSourceHash: (sourceText, locale) =>
      buildSourceHash(
        resolveTranslationSourceFingerprint({
          locale,
          sourceLabel: 'event title',
          sourceText,
        }),
      ),
    buildJobRow: buildEventTranslationJobRow,
  })
}

async function enqueueTagDiscoveryJobs(
  startedAtMs: number,
  maxJobs: number,
  locales: NonDefaultLocale[],
  providerSignature: string,
  cursor: DiscoveryCursor,
): Promise<number> {
  return enqueueTranslationDiscoveryJobs(startedAtMs, maxJobs, locales, providerSignature, {
    cursor,
    loadSourcePage: loadTagSourcePage,
    loadTranslationMetaMap: loadTagTranslationMetaMap,
    getSourceId: (sourceRow) => sourceRow.id,
    getSourceText: (sourceRow) => sourceRow.name,
    buildJobRow: buildTagTranslationJobRow,
  })
}

async function enqueueEventRulesDiscoveryJobs(
  startedAtMs: number,
  maxJobs: number,
  locales: NonDefaultLocale[],
  providerSignature: string,
  cursor: DiscoveryCursor,
): Promise<number> {
  return enqueueTranslationDiscoveryJobs(startedAtMs, maxJobs, locales, providerSignature, {
    cursor,
    loadSourcePage: loadEventRulesSourcePage,
    loadTranslationMetaMap: loadEventRulesTranslationMetaMap,
    getSourceId: (sourceRow) => sourceRow.id,
    getSourceCursor: (sourceRow) => sourceRow.cursor,
    getSourceText: (sourceRow) => sourceRow.rules,
    buildJobRow: buildEventRulesTranslationJobRow,
  })
}

async function enqueueTranslationDiscoveryJobs<TSource>(
  startedAtMs: number,
  maxJobs: number,
  locales: NonDefaultLocale[],
  providerSignature: string,
  config: TranslationDiscoveryConfig<TSource>,
): Promise<number> {
  if (maxJobs <= 0 || locales.length === 0) {
    return 0
  }

  let enqueued = 0
  const { cursor } = config

  while (
    enqueued < maxJobs &&
    !cursor.exhausted &&
    cursor.scanned < DISCOVERY_SCAN_ROW_LIMIT &&
    !isTimeLimitReached(startedAtMs)
  ) {
    const page = await config.loadSourcePage(cursor.after, cursor.eventIds)
    cursor.scanned += page.rawCount
    if (page.rawCount === 0) {
      advanceDiscoveryCursor(cursor, page)
      break
    }

    if (page.sourceRows.length > 0) {
      const metaMap = await config.loadTranslationMetaMap(page.sourceRows, locales)
      const availableAt = new Date().toISOString()
      const rowsToUpsert: JobUpsertRow[] = []
      let reachedJobLimit = false
      let lastCompletedId = cursor.after

      async function flushJobs() {
        if (rowsToUpsert.length > 0) {
          enqueued += await upsertJobs(rowsToUpsert.splice(0))
        }
      }

      for (const sourceRow of page.sourceRows) {
        if (reachedJobLimit || isTimeLimitReached(startedAtMs)) {
          reachedJobLimit = true
          break
        }

        const sourceText = config.getSourceText(sourceRow)
        for (const locale of locales) {
          if (enqueued >= maxJobs) {
            reachedJobLimit = true
            break
          }

          const key = `${config.getSourceId(sourceRow)}:${locale}`
          const sourceHash = config.getSourceHash?.(sourceText, locale) ?? buildSourceHash(sourceText)
          const existing = metaMap.get(key)
          if (existing?.is_manual || existing?.source_hash === sourceHash) {
            continue
          }

          rowsToUpsert.push(
            config.buildJobRow({
              sourceRow,
              locale,
              dedupeKey: key,
              sourceHash,
              providerSignature,
              availableAt,
            }),
          )
          if (rowsToUpsert.length >= Math.min(JOB_UPSERT_BATCH_SIZE, maxJobs - enqueued)) {
            await flushJobs()
          }
        }
        if (!reachedJobLimit) {
          lastCompletedId = config.getSourceCursor?.(sourceRow) ?? String(config.getSourceId(sourceRow))
        }
      }

      await flushJobs()

      if (reachedJobLimit) {
        cursor.after = lastCompletedId
        break
      }
    }

    advanceDiscoveryCursor(cursor, page)
  }

  return enqueued
}

function encodeEventCursor(row: { createdAt: string; id: string }) {
  return JSON.stringify([row.createdAt, row.id])
}

function decodeEventCursor(value: string | null | undefined): [string, string] | null {
  if (!value?.startsWith('[')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(value)
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      Number.isFinite(Date.parse(parsed[0])) &&
      typeof parsed[1] === 'string' &&
      /^[A-Za-z0-9]{26}$/.test(parsed[1])
    ) {
      return [parsed[0], parsed[1]]
    }
  } catch {
    return null
  }
  return null
}

function buildEventDiscoveryCursorCondition(after: string | null) {
  const cursor = decodeEventCursor(after)
  return cursor
    ? sql`(${eventsTable.created_at}, ${eventsTable.id}) > (${cursor[0]}::timestamptz, ${cursor[1]}::char(26))`
    : undefined
}

async function loadEventSourcePage(
  after: string | null,
  eventIds: string[] | null,
): Promise<TranslationDiscoveryPage<EventSourceRow>> {
  const events = await db
    .select({
      id: eventsTable.id,
      createdAt: sql<string>`${eventsTable.created_at}::text`,
      title: eventsTable.title,
    })
    .from(eventsTable)
    .where(
      and(
        ne(eventsTable.status, 'resolved'),
        isNull(eventsTable.resolved_at),
        buildEventDiscoveryCursorCondition(after),
        eventIds === null ? undefined : inArray(eventsTable.id, eventIds),
      ),
    )
    .orderBy(asc(eventsTable.created_at), asc(eventsTable.id))
    .limit(DISCOVERY_SCAN_PAGE_SIZE)

  return {
    rawCount: events.length,
    lastId: events.length ? encodeEventCursor(events.at(-1)!) : null,
    sourceRows: events
      .map((row) => ({
        cursor: encodeEventCursor(row),
        id: row.id,
        title: typeof row.title === 'string' ? row.title.trim() : '',
      }))
      .filter((row) => row.title.length > 0),
  }
}

async function loadEventRulesSourcePage(
  after: string | null,
  eventIds: string[] | null,
): Promise<TranslationDiscoveryPage<EventRulesSourceRow>> {
  const events = await db
    .select({
      id: eventsTable.id,
      createdAt: sql<string>`${eventsTable.created_at}::text`,
      rules: eventsTable.rules,
    })
    .from(eventsTable)
    .where(
      and(
        ne(eventsTable.status, 'resolved'),
        isNull(eventsTable.resolved_at),
        sql`NULLIF(TRIM(COALESCE(${eventsTable.rules}, '')), '') IS NOT NULL`,
        buildEventDiscoveryCursorCondition(after),
        eventIds === null ? undefined : inArray(eventsTable.id, eventIds),
      ),
    )
    .orderBy(asc(eventsTable.created_at), asc(eventsTable.id))
    .limit(DISCOVERY_SCAN_PAGE_SIZE)

  return {
    rawCount: events.length,
    lastId: events.length ? encodeEventCursor(events.at(-1)!) : null,
    sourceRows: events
      .map((row) => ({
        cursor: encodeEventCursor(row),
        id: row.id,
        rules: typeof row.rules === 'string' ? row.rules.trim() : '',
      }))
      .filter((row) => Boolean(row.rules)),
  }
}

async function loadTagSourcePage(after: string | null): Promise<TranslationDiscoveryPage<TagSourceRow>> {
  const tags = await db
    .select({
      id: tagsTable.id,
      name: tagsTable.name,
    })
    .from(tagsTable)
    .where(after && /^\d+$/.test(after) ? gt(tagsTable.id, Number(after)) : undefined)
    .orderBy(asc(tagsTable.id))
    .limit(DISCOVERY_SCAN_PAGE_SIZE)

  return {
    rawCount: tags.length,
    lastId: tags.length > 0 ? String(tags.at(-1)!.id) : null,
    sourceRows: tags
      .map((row) => ({ id: row.id, name: typeof row.name === 'string' ? row.name.trim() : '' }))
      .filter((row) => row.name.length > 0),
  }
}

async function loadEventTranslationMetaMap(sourceRows: EventSourceRow[], locales: NonDefaultLocale[]) {
  const eventIds = sourceRows.map((row) => row.id)
  const translationRows = await db
    .select({
      event_id: eventTranslationsTable.event_id,
      locale: eventTranslationsTable.locale,
      source_hash: eventTranslationsTable.source_hash,
      is_manual: eventTranslationsTable.is_manual,
    })
    .from(eventTranslationsTable)
    .where(and(inArray(eventTranslationsTable.event_id, eventIds), inArray(eventTranslationsTable.locale, locales)))

  return buildEventTranslationMetaMap(translationRows as EventTranslationMetaRow[])
}

function buildEventRulesTranslationMetaMap(rows: EventRulesTranslationMetaRow[]): Map<string, TranslationMeta> {
  const map = new Map<string, TranslationMeta>()
  for (const row of rows) {
    if (!isNonDefaultLocale(row.locale)) {
      continue
    }
    map.set(`${row.event_id}:${row.locale}`, {
      source_hash: typeof row.rules_source_hash === 'string' ? row.rules_source_hash : null,
      is_manual: Boolean(row.rules_is_manual),
    })
  }
  return map
}

async function loadEventRulesTranslationMetaMap(sourceRows: EventRulesSourceRow[], locales: NonDefaultLocale[]) {
  const eventIds = sourceRows.map((row) => row.id)
  const translationRows = await db
    .select({
      event_id: eventTranslationsTable.event_id,
      locale: eventTranslationsTable.locale,
      rules_source_hash: eventTranslationsTable.rules_source_hash,
      rules_is_manual: eventTranslationsTable.rules_is_manual,
    })
    .from(eventTranslationsTable)
    .where(and(inArray(eventTranslationsTable.event_id, eventIds), inArray(eventTranslationsTable.locale, locales)))

  return buildEventRulesTranslationMetaMap(translationRows as EventRulesTranslationMetaRow[])
}

async function loadTagTranslationMetaMap(sourceRows: TagSourceRow[], locales: NonDefaultLocale[]) {
  const tagIds = sourceRows.map((row) => row.id)
  const translationRows = await db
    .select({
      tag_id: tagTranslationsTable.tag_id,
      locale: tagTranslationsTable.locale,
      source_hash: tagTranslationsTable.source_hash,
      is_manual: tagTranslationsTable.is_manual,
    })
    .from(tagTranslationsTable)
    .where(and(inArray(tagTranslationsTable.tag_id, tagIds), inArray(tagTranslationsTable.locale, locales)))

  return buildTagTranslationMetaMap(translationRows as TagTranslationMetaRow[])
}

function buildEventTranslationJobRow({
  sourceRow,
  locale,
  dedupeKey,
  sourceHash,
  providerSignature,
  availableAt,
}: BuildTranslationJobRowInput<EventSourceRow>): JobUpsertRow {
  return {
    job_type: EVENT_TITLE_TRANSLATION_JOB_TYPE,
    dedupe_key: dedupeKey,
    payload: {
      event_id: sourceRow.id,
      locale,
      source_title: sourceRow.title,
      source_hash: sourceHash,
      provider_signature: providerSignature,
    },
    status: 'pending',
    attempts: 0,
    max_attempts: DEFAULT_MAX_ATTEMPTS,
    available_at: availableAt,
    reserved_at: null,
    last_error: null,
  }
}

function buildEventRulesTranslationJobRow({
  sourceRow,
  locale,
  dedupeKey,
  sourceHash,
  providerSignature,
  availableAt,
}: BuildTranslationJobRowInput<EventRulesSourceRow>): JobUpsertRow {
  return {
    job_type: EVENT_RULES_TRANSLATION_JOB_TYPE,
    dedupe_key: dedupeKey,
    payload: {
      event_id: sourceRow.id,
      locale,
      source_rules: sourceRow.rules,
      source_hash: sourceHash,
      provider_signature: providerSignature,
    },
    status: 'pending',
    attempts: 0,
    max_attempts: DEFAULT_MAX_ATTEMPTS,
    available_at: availableAt,
    reserved_at: null,
    last_error: null,
  }
}

function buildTagTranslationJobRow({
  sourceRow,
  locale,
  dedupeKey,
  sourceHash,
  providerSignature,
  availableAt,
}: BuildTranslationJobRowInput<TagSourceRow>): JobUpsertRow {
  return {
    job_type: TAG_NAME_TRANSLATION_JOB_TYPE,
    dedupe_key: dedupeKey,
    payload: {
      tag_id: sourceRow.id,
      locale,
      source_name: sourceRow.name,
      source_hash: sourceHash,
      provider_signature: providerSignature,
    },
    status: 'pending',
    attempts: 0,
    max_attempts: DEFAULT_MAX_ATTEMPTS,
    available_at: availableAt,
    reserved_at: null,
    last_error: null,
  }
}

async function enqueueMissingOrOutdatedTranslationJobs(
  startedAtMs: number,
  locales: NonDefaultLocale[],
  providerSignature: string,
  automaticTranslationsEnabled: boolean,
  rulesTranslationsEnabled: boolean,
  cursors: Record<DiscoveryCursorKey, DiscoveryCursor>,
) {
  const discoverTags = automaticTranslationsEnabled && !cursors['tag-name'].exhausted
  const enabledTypes =
    (automaticTranslationsEnabled ? 1 : 0) + (discoverTags ? 1 : 0) + (rulesTranslationsEnabled ? 1 : 0)
  const perTypeTarget = Math.max(1, Math.floor(DISCOVERY_ENQUEUE_TARGET / Math.max(1, enabledTypes)))
  let enqueuedEventJobs = automaticTranslationsEnabled
    ? await enqueueEventDiscoveryJobs(startedAtMs, perTypeTarget, locales, providerSignature, cursors['event-title'])
    : 0
  let enqueuedTagJobs = discoverTags
    ? await enqueueTagDiscoveryJobs(startedAtMs, perTypeTarget, locales, providerSignature, cursors['tag-name'])
    : 0
  let enqueuedEventRulesJobs = rulesTranslationsEnabled
    ? await enqueueEventRulesDiscoveryJobs(
        startedAtMs,
        perTypeTarget,
        locales,
        providerSignature,
        cursors['event-rules'],
      )
    : 0
  let remainingCapacity = DISCOVERY_ENQUEUE_TARGET - enqueuedEventJobs - enqueuedTagJobs - enqueuedEventRulesJobs

  if (remainingCapacity > 0 && automaticTranslationsEnabled && !isTimeLimitReached(startedAtMs)) {
    enqueuedEventJobs += await enqueueEventDiscoveryJobs(
      startedAtMs,
      remainingCapacity,
      locales,
      providerSignature,
      cursors['event-title'],
    )
    remainingCapacity = DISCOVERY_ENQUEUE_TARGET - enqueuedEventJobs - enqueuedTagJobs - enqueuedEventRulesJobs
  }
  if (remainingCapacity > 0 && discoverTags && !isTimeLimitReached(startedAtMs)) {
    enqueuedTagJobs += await enqueueTagDiscoveryJobs(
      startedAtMs,
      remainingCapacity,
      locales,
      providerSignature,
      cursors['tag-name'],
    )
    remainingCapacity = DISCOVERY_ENQUEUE_TARGET - enqueuedEventJobs - enqueuedTagJobs - enqueuedEventRulesJobs
  }
  if (remainingCapacity > 0 && rulesTranslationsEnabled && !isTimeLimitReached(startedAtMs)) {
    enqueuedEventRulesJobs += await enqueueEventRulesDiscoveryJobs(
      startedAtMs,
      remainingCapacity,
      locales,
      providerSignature,
      cursors['event-rules'],
    )
  }

  return {
    enqueuedEventJobs,
    enqueuedTagJobs,
    enqueuedEventRulesJobs,
  }
}
