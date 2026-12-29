import { and, asc, eq, inArray, isNull, like, lte, or, sql } from 'drizzle-orm'
import { revalidateTag } from 'next/cache'
import { createHash } from 'node:crypto'

import type { NonDefaultLocale } from '@/i18n/locales'
import type {
  EventRulesTranslationJobPayload,
  EventTranslationJobPayload,
  TagTranslationJobPayload,
} from '@/lib/translations/jobs'

import {
  loadAutomaticTranslationsEnabled,
  loadEnabledLocales,
  loadRulesTranslationsEnabled,
} from '@/i18n/locale-settings'
import { LOCALE_LABELS } from '@/i18n/locales'
import { loadOpenRouterProviderSettings } from '@/lib/ai/market-context-config'
import { requestOpenRouterCompletion } from '@/lib/ai/openrouter'
import { cacheTags } from '@/lib/cache-tags'
import {
  event_translations as eventTranslationsTable,
  events as eventsTable,
  jobs as jobsTable,
  tag_translations as tagTranslationsTable,
  tags as tagsTable,
} from '@/lib/db/schema'
import { db } from '@/lib/drizzle'
import { buildCronJsonResponse, handleCronRoute } from '@/lib/sync/cron-route'
import {
  assertTranslationUsesExpectedScript,
  groupTranslationsByLocale,
  resolveDeterministicTranslation,
  resolveTranslationSourceFingerprint,
} from '@/lib/translations/batch'
import { invalidateEventTranslations } from '@/lib/translations/cache'
import {
  isNonDefaultLocale,
  parseEventJobPayload,
  parseEventRulesJobPayload,
  parseTagJobPayload,
} from '@/lib/translations/jobs'
import { buildTranslationLocaleSchedulingExpressions } from '@/lib/translations/scheduling'

export const maxDuration = 60

const SYNC_TIME_LIMIT_MS = 55_000
const JOB_BATCH_SIZE = 120
const TRANSLATION_LOCALE_CONCURRENCY = 11
const OPENROUTER_TRANSLATION_TIMEOUT_MS = 35_000
const MIN_OPENROUTER_TRANSLATION_TIMEOUT_MS = 5_000
const MAX_PROVIDER_TRANSLATION_BATCH_SIZE = 20
const TRANSLATION_COMPLETION_BUFFER_MS = 5_000
const PROCESSING_LEASE_STALE_MS = 10 * 60 * 1000
const DEFAULT_MAX_ATTEMPTS = 2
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

interface JobIdentity {
  targetId: string
  locale: string
}

interface EventSourceRow {
  id: string
  title: string
  status: string
  resolved_at: Date | null
  rules: string | null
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

interface TranslationJobStats {
  scanned: number
  completed: number
  deferred: number
  retried: number
  failed: number
  recoveredStale: number
  skippedManual: number
  skippedResolved: number
  skippedUpToDate: number
  timeLimitReached: boolean
  errors: { jobType: string; targetId: string; locale: string; error: string }[]
}

type TranslationSourceLabel = 'event title' | 'event rules' | 'tag name'

interface TranslationBatchInputRow {
  id: string
  sourceText: string
  locale: NonDefaultLocale
  sourceLabel: TranslationSourceLabel
}

interface PendingEventTranslationJob {
  kind: typeof EVENT_TITLE_TRANSLATION_JOB_TYPE
  claimed: TranslationJobRow
  identity: JobIdentity
  eventId: string
  locale: NonDefaultLocale
  sourceHash: string
  sourceText: string
  nextPayload: EventTranslationJobPayload
}

interface PendingTagTranslationJob {
  kind: typeof TAG_NAME_TRANSLATION_JOB_TYPE
  claimed: TranslationJobRow
  identity: JobIdentity
  tagId: number
  locale: NonDefaultLocale
  sourceHash: string
  sourceText: string
  nextPayload: TagTranslationJobPayload
}

interface PendingEventRulesTranslationJob {
  eventTitle: string
  kind: typeof EVENT_RULES_TRANSLATION_JOB_TYPE
  claimed: TranslationJobRow
  identity: JobIdentity
  eventId: string
  locale: NonDefaultLocale
  sourceHash: string
  sourceText: string
  nextPayload: EventRulesTranslationJobPayload
}

type PendingTranslationJob = PendingEventTranslationJob | PendingEventRulesTranslationJob | PendingTagTranslationJob

interface ClaimedEventTranslationJob {
  kind: typeof EVENT_TITLE_TRANSLATION_JOB_TYPE
  claimed: TranslationJobRow
  identity: JobIdentity
  payload: EventTranslationJobPayload
}

interface ClaimedTagTranslationJob {
  kind: typeof TAG_NAME_TRANSLATION_JOB_TYPE
  claimed: TranslationJobRow
  identity: JobIdentity
  payload: TagTranslationJobPayload
}

interface ClaimedEventRulesTranslationJob {
  kind: typeof EVENT_RULES_TRANSLATION_JOB_TYPE
  claimed: TranslationJobRow
  identity: JobIdentity
  payload: EventRulesTranslationJobPayload
}

type ClaimedTranslationJob = ClaimedEventTranslationJob | ClaimedEventRulesTranslationJob | ClaimedTagTranslationJob

function buildSourceHash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function buildBackoffMs(attempts: number) {
  const seconds = Math.min(60 * 60, 2 ** Math.max(1, attempts))
  return seconds * 1000
}

function normalizeTranslatedText(value: string) {
  return value
    .trim()
    .replace(/^['"`“”‘’\s]+/, '')
    .replace(/['"`“”‘’\s]+$/, '')
    .trim()
}

function isTranslationJobType(value: string): value is TranslationJobType {
  return TRANSLATION_JOB_TYPES.includes(value as TranslationJobType)
}

function normalizeMaxAttempts(value: number | null | undefined) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value
  }

  return DEFAULT_MAX_ATTEMPTS
}

function splitDedupeKey(dedupeKey: string): JobIdentity {
  const [targetId = 'unknown', locale = 'unknown'] = dedupeKey.split(':')
  return { targetId, locale }
}

function getJobIdentity(job: Pick<TranslationJobRow, 'job_type' | 'payload' | 'dedupe_key'>): JobIdentity {
  try {
    if (job.job_type === EVENT_TITLE_TRANSLATION_JOB_TYPE) {
      const payload = parseEventJobPayload(job.payload, job.dedupe_key)
      return {
        targetId: payload.event_id,
        locale: payload.locale,
      }
    }

    if (job.job_type === EVENT_RULES_TRANSLATION_JOB_TYPE) {
      const payload = parseEventRulesJobPayload(job.payload, job.dedupe_key)
      return { targetId: payload.event_id, locale: payload.locale }
    }

    if (job.job_type === TAG_NAME_TRANSLATION_JOB_TYPE) {
      const payload = parseTagJobPayload(job.payload, job.dedupe_key)
      return {
        targetId: String(payload.tag_id),
        locale: payload.locale,
      }
    }
  } catch {
    // Fall through to dedupe key parsing
  }

  return splitDedupeKey(job.dedupe_key)
}

function isTimeLimitReached(startedAtMs: number) {
  return Date.now() - startedAtMs >= SYNC_TIME_LIMIT_MS
}

function buildProviderSignature(model: string | undefined) {
  return `openrouter:${model?.trim() || 'automatic'}`
}

function buildEventTranslationMetaMap(rows: EventTranslationMetaRow[]) {
  const map = new Map<string, { source_hash: string | null; is_manual: boolean }>()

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

function buildEventRulesTranslationMetaMap(rows: EventRulesTranslationMetaRow[]) {
  const map = new Map<string, { source_hash: string | null; is_manual: boolean }>()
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

function buildTagTranslationMetaMap(rows: TagTranslationMetaRow[]) {
  const map = new Map<string, { source_hash: string | null; is_manual: boolean }>()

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

async function fetchCandidateJobs(
  nowIso: string,
  locales: NonDefaultLocale[],
  automaticTranslationsEnabled: boolean,
  rulesTranslationsEnabled: boolean,
): Promise<TranslationJobRow[]> {
  if (locales.length === 0) {
    return []
  }

  const enabledJobTypes = [
    ...(automaticTranslationsEnabled ? [EVENT_TITLE_TRANSLATION_JOB_TYPE, TAG_NAME_TRANSLATION_JOB_TYPE] : []),
    ...(rulesTranslationsEnabled ? [EVENT_RULES_TRANSLATION_JOB_TYPE] : []),
  ]
  if (enabledJobTypes.length === 0) {
    return []
  }

  const localeExpression = sql<string>`split_part(${jobsTable.dedupe_key}, ':', 2)`
  const { localePriorityExpression, localeWeightExpression } = buildTranslationLocaleSchedulingExpressions(
    localeExpression,
    locales,
  )
  const localeRankExpression = sql<number>`row_number() OVER (
    PARTITION BY ${localeExpression}
    ORDER BY ${jobsTable.available_at}, ${jobsTable.updated_at}, ${jobsTable.id}
  )`
  // Preserve the weighted merge sequence in SQL: locale i gets n - i slots per cycle.
  const weightedCycleSize = (locales.length * (locales.length + 1)) / 2
  const weightedPositionExpression = sql<number>`
    floor((${localeRankExpression} - 1) / ${localeWeightExpression}) * ${weightedCycleSize}
    + ${weightedCycleSize}
    - (
      (${locales.length} - ((${localeRankExpression} - 1) % ${localeWeightExpression}))
      * ((${locales.length} - ((${localeRankExpression} - 1) % ${localeWeightExpression})) + 1) / 2
    )
    + ${localePriorityExpression}
  `

  const rows = await db
    .select({
      id: jobsTable.id,
      job_type: jobsTable.job_type,
      dedupe_key: jobsTable.dedupe_key,
      payload: jobsTable.payload,
      status: jobsTable.status,
      attempts: jobsTable.attempts,
      max_attempts: jobsTable.max_attempts,
      available_at: jobsTable.available_at,
    })
    .from(jobsTable)
    .where(
      and(
        inArray(jobsTable.job_type, enabledJobTypes),
        eq(jobsTable.status, 'pending'),
        lte(jobsTable.available_at, new Date(nowIso)),
        or(...locales.map((locale) => like(jobsTable.dedupe_key, `%:${locale}`))),
      ),
    )
    .orderBy(
      asc(weightedPositionExpression),
      asc(localePriorityExpression),
      asc(jobsTable.available_at),
      asc(jobsTable.updated_at),
      asc(jobsTable.id),
    )
    .limit(JOB_BATCH_SIZE)

  return rows as TranslationJobRow[]
}

async function recoverStaleProcessingJobs(
  now: Date,
  automaticTranslationsEnabled: boolean,
  rulesTranslationsEnabled: boolean,
) {
  const staleThreshold = new Date(now.getTime() - PROCESSING_LEASE_STALE_MS)
  const enabledJobTypes = [
    ...(automaticTranslationsEnabled ? [EVENT_TITLE_TRANSLATION_JOB_TYPE, TAG_NAME_TRANSLATION_JOB_TYPE] : []),
    ...(rulesTranslationsEnabled ? [EVENT_RULES_TRANSLATION_JOB_TYPE] : []),
  ]
  if (enabledJobTypes.length === 0) {
    return 0
  }
  const recoveredRows = await db
    .update(jobsTable)
    .set({
      status: 'pending',
      available_at: now,
      reserved_at: null,
      last_error: 'Recovered stale translation processing lease.',
    })
    .where(
      and(
        inArray(jobsTable.job_type, enabledJobTypes),
        eq(jobsTable.status, 'processing'),
        or(isNull(jobsTable.reserved_at), lte(jobsTable.reserved_at, staleThreshold)),
      ),
    )
    .returning({ id: jobsTable.id })

  return recoveredRows.length
}

async function releaseClaimedJobs(jobs: TranslationJobRow[]) {
  if (jobs.length === 0) {
    return 0
  }

  const releasedRows = await db
    .update(jobsTable)
    .set({
      status: 'pending',
      available_at: new Date(),
      reserved_at: null,
    })
    .where(
      and(
        inArray(
          jobsTable.id,
          jobs.map((job) => job.id),
        ),
        eq(jobsTable.status, 'processing'),
      ),
    )
    .returning({ id: jobsTable.id })

  return releasedRows.length
}

async function claimJob(job: TranslationJobRow, nowIso: string): Promise<TranslationJobRow | null> {
  if (!isTranslationJobType(job.job_type)) {
    return null
  }

  const claimedRows = await db
    .update(jobsTable)
    .set({
      status: 'processing',
      reserved_at: new Date(nowIso),
      last_error: null,
    })
    .where(
      and(
        eq(jobsTable.id, job.id),
        eq(jobsTable.job_type, job.job_type),
        eq(jobsTable.status, 'pending'),
        lte(jobsTable.available_at, new Date(nowIso)),
      ),
    )
    .returning({
      id: jobsTable.id,
      job_type: jobsTable.job_type,
      dedupe_key: jobsTable.dedupe_key,
      payload: jobsTable.payload,
      status: jobsTable.status,
      attempts: jobsTable.attempts,
      max_attempts: jobsTable.max_attempts,
      available_at: jobsTable.available_at,
    })

  return (claimedRows[0] as TranslationJobRow | undefined) ?? null
}

async function completeJob(
  job: TranslationJobRow,
  payload: EventTranslationJobPayload | EventRulesTranslationJobPayload | TagTranslationJobPayload,
) {
  await db
    .update(jobsTable)
    .set({
      status: 'completed',
      attempts: (job.attempts ?? 0) + 1,
      available_at: new Date(),
      reserved_at: null,
      last_error: null,
      payload,
    })
    .where(and(eq(jobsTable.id, job.id), eq(jobsTable.job_type, job.job_type)))
}

async function scheduleRetry(job: TranslationJobRow, rawError: unknown): Promise<{ retryScheduled: boolean }> {
  const attempts = (job.attempts ?? 0) + 1
  const maxAttempts = normalizeMaxAttempts(job.max_attempts)
  const exhausted = attempts >= maxAttempts
  const retryAt = exhausted ? new Date() : new Date(Date.now() + buildBackoffMs(attempts))
  const message = rawError instanceof Error ? rawError.message : String(rawError)
  const truncatedMessage = message.slice(0, 1000)

  await db
    .update(jobsTable)
    .set({
      status: exhausted ? 'failed' : 'pending',
      attempts,
      available_at: retryAt,
      reserved_at: null,
      last_error: truncatedMessage,
    })
    .where(and(eq(jobsTable.id, job.id), eq(jobsTable.job_type, job.job_type)))

  return { retryScheduled: !exhausted }
}

async function loadEventSourcesMap(eventIds: string[]) {
  const uniqueIds = [...new Set(eventIds)]
  const map = new Map<string, { resolved: boolean; title: string; originalTitle: string; rules: string | null }>()
  if (uniqueIds.length === 0) {
    return map
  }

  const rows = await db
    .select({
      id: eventsTable.id,
      title: eventsTable.title,
      rules: eventsTable.rules,
      status: eventsTable.status,
      resolved_at: eventsTable.resolved_at,
    })
    .from(eventsTable)
    .where(inArray(eventsTable.id, uniqueIds))

  for (const row of rows as EventSourceRow[]) {
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    if (!title) {
      continue
    }
    map.set(row.id, {
      resolved: row.status === 'resolved' || row.resolved_at !== null,
      title,
      originalTitle: row.title,
      rules: typeof row.rules === 'string' && row.rules.trim() ? row.rules.trim() : null,
    })
  }

  return map
}

async function loadTagSourcesMap(tagIds: number[]) {
  const uniqueIds = [...new Set(tagIds)]
  const map = new Map<number, string>()
  if (uniqueIds.length === 0) {
    return map
  }

  const rows = await db
    .select({
      id: tagsTable.id,
      name: tagsTable.name,
    })
    .from(tagsTable)
    .where(inArray(tagsTable.id, uniqueIds))

  for (const row of rows as TagSourceRow[]) {
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (!name) {
      continue
    }
    map.set(row.id, name)
  }

  return map
}

async function loadEventTranslationMetaMapForJobs(eventIds: string[], locales: NonDefaultLocale[]) {
  const uniqueEventIds = [...new Set(eventIds)]
  const uniqueLocales = [...new Set(locales)]
  if (uniqueEventIds.length === 0 || uniqueLocales.length === 0) {
    return new Map<string, { source_hash: string | null; is_manual: boolean }>()
  }

  const rows = await db
    .select({
      event_id: eventTranslationsTable.event_id,
      locale: eventTranslationsTable.locale,
      is_manual: eventTranslationsTable.is_manual,
      source_hash: eventTranslationsTable.source_hash,
    })
    .from(eventTranslationsTable)
    .where(
      and(
        inArray(eventTranslationsTable.event_id, uniqueEventIds),
        inArray(eventTranslationsTable.locale, uniqueLocales),
      ),
    )

  return buildEventTranslationMetaMap(rows as EventTranslationMetaRow[])
}

async function loadEventRulesTranslationMetaMapForJobs(eventIds: string[], locales: NonDefaultLocale[]) {
  const uniqueEventIds = [...new Set(eventIds)]
  const uniqueLocales = [...new Set(locales)]
  if (uniqueEventIds.length === 0 || uniqueLocales.length === 0) {
    return new Map<string, { source_hash: string | null; is_manual: boolean }>()
  }

  const rows = await db
    .select({
      event_id: eventTranslationsTable.event_id,
      locale: eventTranslationsTable.locale,
      rules_source_hash: eventTranslationsTable.rules_source_hash,
      rules_is_manual: eventTranslationsTable.rules_is_manual,
    })
    .from(eventTranslationsTable)
    .where(
      and(
        inArray(eventTranslationsTable.event_id, uniqueEventIds),
        inArray(eventTranslationsTable.locale, uniqueLocales),
      ),
    )

  return buildEventRulesTranslationMetaMap(rows as EventRulesTranslationMetaRow[])
}

async function loadTagTranslationMetaMapForJobs(tagIds: number[], locales: NonDefaultLocale[]) {
  const uniqueTagIds = [...new Set(tagIds)]
  const uniqueLocales = [...new Set(locales)]
  if (uniqueTagIds.length === 0 || uniqueLocales.length === 0) {
    return new Map<string, { source_hash: string | null; is_manual: boolean }>()
  }

  const rows = await db
    .select({
      tag_id: tagTranslationsTable.tag_id,
      locale: tagTranslationsTable.locale,
      is_manual: tagTranslationsTable.is_manual,
      source_hash: tagTranslationsTable.source_hash,
    })
    .from(tagTranslationsTable)
    .where(and(inArray(tagTranslationsTable.tag_id, uniqueTagIds), inArray(tagTranslationsTable.locale, uniqueLocales)))

  return buildTagTranslationMetaMap(rows as TagTranslationMetaRow[])
}

async function upsertAutoEventTranslation(
  eventId: string,
  locale: NonDefaultLocale,
  title: string,
  sourceHash: string,
) {
  const payload = {
    event_id: eventId,
    locale,
    title,
    source_hash: sourceHash,
    is_manual: false,
  }

  const affectedRows = await db
    .insert(eventTranslationsTable)
    .values(payload)
    .onConflictDoUpdate({
      target: [eventTranslationsTable.event_id, eventTranslationsTable.locale],
      set: payload,
      setWhere: eq(eventTranslationsTable.is_manual, false),
    })
    .returning({ event_id: eventTranslationsTable.event_id, locale: eventTranslationsTable.locale })

  invalidateEventTranslations(affectedRows)
}

async function upsertAutoEventRulesTranslation(
  eventId: string,
  eventTitle: string,
  locale: NonDefaultLocale,
  rules: string,
  sourceHash: string,
) {
  const payload = {
    event_id: eventId,
    locale,
    title: eventTitle,
    source_hash: '',
    is_manual: false,
    rules,
    rules_source_hash: sourceHash,
    rules_is_manual: false,
  }

  const affectedRows = await db
    .insert(eventTranslationsTable)
    .values(payload)
    .onConflictDoUpdate({
      target: [eventTranslationsTable.event_id, eventTranslationsTable.locale],
      set: {
        rules: sql`excluded.rules`,
        rules_source_hash: sql`excluded.rules_source_hash`,
        rules_is_manual: false,
      },
      setWhere: eq(eventTranslationsTable.rules_is_manual, false),
    })
    .returning({ event_id: eventTranslationsTable.event_id, locale: eventTranslationsTable.locale })

  invalidateEventTranslations(affectedRows)
}

async function upsertAutoTagTranslation(tagId: number, locale: NonDefaultLocale, name: string, sourceHash: string) {
  const payload = {
    tag_id: tagId,
    locale,
    name,
    source_hash: sourceHash,
    is_manual: false,
  }

  const affectedRows = await db
    .insert(tagTranslationsTable)
    .values(payload)
    .onConflictDoUpdate({
      target: [tagTranslationsTable.tag_id, tagTranslationsTable.locale],
      set: payload,
      setWhere: eq(tagTranslationsTable.is_manual, false),
    })
    .returning({ tag_id: tagTranslationsTable.tag_id })

  if (affectedRows.length > 0) {
    revalidateTag(cacheTags.mainTags(locale), { expire: 0 })
    revalidateTag(cacheTags.mainTagName(tagId, locale), { expire: 0 })
  }
}
function extractJsonObject(raw: string) {
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }

  let withoutFences = trimmed
  if (withoutFences.startsWith('```')) {
    const firstNewline = withoutFences.indexOf('\n')
    if (firstNewline !== -1) {
      withoutFences = withoutFences.slice(firstNewline + 1)
      if (withoutFences.endsWith('```')) {
        withoutFences = withoutFences.slice(0, -3)
      }
      withoutFences = withoutFences.trim()
    }
  }

  const firstBrace = withoutFences.indexOf('{')
  const lastBrace = withoutFences.lastIndexOf('}')

  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return withoutFences
  }

  return withoutFences.slice(firstBrace, lastBrace + 1)
}

function parseBatchTranslationResponse(raw: string, expectedRows: TranslationBatchInputRow[]) {
  const jsonPayload = extractJsonObject(raw)
  const expectedRowsById = new Map(expectedRows.map((row) => [row.id, row]))

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonPayload)
  } catch {
    throw new Error('Model returned invalid JSON for translation batch.')
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Model returned an unexpected translation batch payload.')
  }

  const rows = (parsed as { translations?: unknown }).translations
  if (!Array.isArray(rows)) {
    throw new TypeError('Model did not return a translations array.')
  }

  const result = new Map<string, string>()

  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      continue
    }

    const id = typeof (row as { id?: unknown }).id === 'string' ? (row as { id: string }).id : ''
    const translatedText = typeof (row as { text?: unknown }).text === 'string' ? (row as { text: string }).text : ''
    const normalizedText = normalizeTranslatedText(translatedText)

    if (!id || !normalizedText) {
      continue
    }

    const expectedRow = expectedRowsById.get(id)
    if (!expectedRow) {
      throw new Error(`Model returned unexpected translation id ${id}.`)
    }
    if (result.has(id)) {
      throw new Error(`Model returned duplicate translation id ${id}.`)
    }

    assertTranslationUsesExpectedScript({
      locale: expectedRow.locale,
      sourceText: expectedRow.sourceText,
      translatedText: normalizedText,
    })
    result.set(id, normalizedText)
  }

  if (result.size === 0) {
    throw new Error('Model returned no valid translations in the batch payload.')
  }

  return result
}

async function translateBatchText(
  rows: TranslationBatchInputRow[],
  model?: string,
  apiKey?: string,
  timeoutMs = OPENROUTER_TRANSLATION_TIMEOUT_MS,
) {
  if (rows.length === 0) {
    return new Map<string, string>()
  }

  const targetLocale = rows[0]!.locale
  if (rows.some((row) => row.locale !== targetLocale)) {
    throw new Error('Translation batches must contain exactly one target locale.')
  }

  const targetLocaleLabel = LOCALE_LABELS[targetLocale]
  const translatedById = new Map<string, string>()
  const providerRows: TranslationBatchInputRow[] = []

  for (const row of rows) {
    const deterministicTranslation = resolveDeterministicTranslation({
      locale: row.locale,
      sourceLabel: row.sourceLabel,
      sourceText: row.sourceText,
    })
    if (deterministicTranslation) {
      translatedById.set(row.id, deterministicTranslation)
      continue
    }

    providerRows.push(row)
  }

  if (providerRows.length === 0) {
    return translatedById
  }
  if (!apiKey) {
    throw new Error('OpenRouter API key is not configured.')
  }

  const payload = providerRows.map((row) => ({
    id: row.id,
    source_label: row.sourceLabel,
    source_text: row.sourceText,
    locale: row.locale,
    locale_label: LOCALE_LABELS[row.locale],
  }))

  const translated = await requestOpenRouterCompletion(
    [
      {
        role: 'system',
        content: [
          'You are a translation engine specialized in short labels and event titles.',
          'For event Rules, preserve the original meaning exactly: keep URLs, dates, proper nouns, tickers, numbers, and other terms that should not be changed exactly as written. Never reinterpret, add, omit, or invent information.',
          `Translate every item into ${targetLocaleLabel} (${targetLocale}).`,
          'Never translate an item into a different language.',
          'Return only valid JSON.',
        ].join(' '),
      },
      {
        role: 'user',
        content: [
          `Translate each item from English to ${targetLocaleLabel} (${targetLocale}).`,
          'Rules:',
          '- Return only JSON in this exact shape: {"translations":[{"id":"...","text":"..."}]}.',
          '- Include each input id exactly once in the output.',
          '- Keep translation concise and neutral.',
          '- Preserve names, acronyms, tickers, numbers, and dates exactly when appropriate.',
          '- For event Rules, preserve exactly the original meaning. Keep URLs, dates, proper nouns, tickers, numbers, and all other terms that should not be altered exactly as written. Do not reinterpret or add information.',
          '- Do not add notes, explanations, markdown, or extra keys.',
          `Input JSON: ${JSON.stringify(payload)}`,
        ].join('\n'),
      },
    ],
    {
      apiKey,
      model,
      temperature: 0,
      maxTokens: Math.min(4_000, Math.max(250, providerRows.length * 120)),
      timeoutMs,
    },
  )

  const providerTranslations = parseBatchTranslationResponse(translated, providerRows)
  for (const [id, translation] of providerTranslations) {
    translatedById.set(id, translation)
  }

  return translatedById
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function pushJobError(stats: TranslationJobStats, jobType: string, identity: JobIdentity, error: unknown) {
  stats.errors.push({
    jobType,
    targetId: identity.targetId,
    locale: identity.locale,
    error: getErrorMessage(error),
  })
}

async function retryClaimedJob(
  claimed: TranslationJobRow,
  identity: JobIdentity,
  error: unknown,
  stats: TranslationJobStats,
) {
  pushJobError(stats, claimed.job_type, identity, error)

  try {
    const { retryScheduled } = await scheduleRetry(claimed, error)
    if (retryScheduled) {
      stats.retried += 1
    } else {
      stats.failed += 1
    }
  } catch (rescheduleError) {
    stats.failed += 1
    pushJobError(stats, claimed.job_type, identity, rescheduleError)
  }
}

async function processPendingLocaleTranslationJobs(
  pendingJobs: PendingTranslationJob[],
  model: string | undefined,
  apiKey: string | undefined,
  stats: TranslationJobStats,
  timeoutMs: number,
) {
  if (pendingJobs.length === 0) {
    return
  }

  const batchRows: TranslationBatchInputRow[] = pendingJobs.map((job) => ({
    id: job.claimed.id,
    sourceText: job.sourceText,
    locale: job.locale,
    sourceLabel:
      job.kind === EVENT_TITLE_TRANSLATION_JOB_TYPE
        ? 'event title'
        : job.kind === EVENT_RULES_TRANSLATION_JOB_TYPE
          ? 'event rules'
          : 'tag name',
  }))

  let translatedById: Map<string, string>

  try {
    translatedById = await translateBatchText(batchRows, model, apiKey, timeoutMs)
  } catch (error) {
    for (const pendingJob of pendingJobs) {
      await retryClaimedJob(pendingJob.claimed, pendingJob.identity, error, stats)
    }
    return
  }

  for (const pendingJob of pendingJobs) {
    const translatedText = translatedById.get(pendingJob.claimed.id)
    if (!translatedText) {
      await retryClaimedJob(
        pendingJob.claimed,
        pendingJob.identity,
        new Error(`Missing translated text for job ${pendingJob.claimed.id} in batch response.`),
        stats,
      )
      continue
    }

    try {
      if (pendingJob.kind === EVENT_TITLE_TRANSLATION_JOB_TYPE) {
        await upsertAutoEventTranslation(pendingJob.eventId, pendingJob.locale, translatedText, pendingJob.sourceHash)
        await completeJob(pendingJob.claimed, pendingJob.nextPayload)
        stats.completed += 1
        continue
      }

      if (pendingJob.kind === EVENT_RULES_TRANSLATION_JOB_TYPE) {
        await upsertAutoEventRulesTranslation(
          pendingJob.eventId,
          pendingJob.eventTitle,
          pendingJob.locale,
          translatedText,
          pendingJob.sourceHash,
        )
        await completeJob(pendingJob.claimed, pendingJob.nextPayload)
        stats.completed += 1
        continue
      }

      await upsertAutoTagTranslation(pendingJob.tagId, pendingJob.locale, translatedText, pendingJob.sourceHash)
      await completeJob(pendingJob.claimed, pendingJob.nextPayload)
      stats.completed += 1
    } catch (error) {
      await retryClaimedJob(pendingJob.claimed, pendingJob.identity, error, stats)
    }
  }
}

async function processPendingTranslationJobs(
  pendingJobs: PendingTranslationJob[],
  model: string | undefined,
  apiKey: string | undefined,
  stats: TranslationJobStats,
  startedAtMs: number,
) {
  const localeQueues = groupTranslationsByLocale(pendingJobs).map((batch) => [...batch])

  while (localeQueues.some((queue) => queue.length > 0)) {
    const elapsedMs = Date.now() - startedAtMs
    const availableRequestMs = SYNC_TIME_LIMIT_MS - elapsedMs - TRANSLATION_COMPLETION_BUFFER_MS
    if (availableRequestMs < MIN_OPENROUTER_TRANSLATION_TIMEOUT_MS) {
      const unprocessedJobs = localeQueues.flat()
      stats.deferred += await releaseClaimedJobs(unprocessedJobs.map((job) => job.claimed))
      stats.timeLimitReached = true
      break
    }

    const timeoutMs = Math.floor(Math.min(OPENROUTER_TRANSLATION_TIMEOUT_MS, availableRequestMs))
    const batchSize = Math.max(
      1,
      Math.floor((MAX_PROVIDER_TRANSLATION_BATCH_SIZE * timeoutMs) / OPENROUTER_TRANSLATION_TIMEOUT_MS),
    )
    const wave = localeQueues
      .filter((queue) => queue.length > 0)
      .slice(0, TRANSLATION_LOCALE_CONCURRENCY)
      .map((queue) => queue.splice(0, batchSize))

    await Promise.all(
      wave.map((localeBatch) => processPendingLocaleTranslationJobs(localeBatch, model, apiKey, stats, timeoutMs)),
    )
  }
}

async function preparePendingTranslationJobs(
  claimedJobs: ClaimedTranslationJob[],
  providerSignature: string,
  stats: TranslationJobStats,
  startedAtMs: number,
) {
  const pendingJobs: PendingTranslationJob[] = []
  if (claimedJobs.length === 0) {
    return pendingJobs
  }

  const eventJobs = claimedJobs.filter((job) => job.kind === EVENT_TITLE_TRANSLATION_JOB_TYPE)
  const eventRulesJobs = claimedJobs.filter((job) => job.kind === EVENT_RULES_TRANSLATION_JOB_TYPE)
  const tagJobs = claimedJobs.filter((job) => job.kind === TAG_NAME_TRANSLATION_JOB_TYPE)

  const [eventSourceMap, tagSourceMap, eventMetaMap, eventRulesMetaMap, tagMetaMap] = await Promise.all([
    loadEventSourcesMap([
      ...eventJobs.map((job) => job.payload.event_id),
      ...eventRulesJobs.map((job) => job.payload.event_id),
    ]),
    loadTagSourcesMap(tagJobs.map((job) => job.payload.tag_id)),
    loadEventTranslationMetaMapForJobs(
      eventJobs.map((job) => job.payload.event_id),
      eventJobs.map((job) => job.payload.locale),
    ),
    loadEventRulesTranslationMetaMapForJobs(
      eventRulesJobs.map((job) => job.payload.event_id),
      eventRulesJobs.map((job) => job.payload.locale),
    ),
    loadTagTranslationMetaMapForJobs(
      tagJobs.map((job) => job.payload.tag_id),
      tagJobs.map((job) => job.payload.locale),
    ),
  ])

  for (let index = 0; index < claimedJobs.length; index += 1) {
    if (isTimeLimitReached(startedAtMs)) {
      stats.deferred += await releaseClaimedJobs(claimedJobs.slice(index).map((job) => job.claimed))
      stats.timeLimitReached = true
      break
    }

    const claimedJob = claimedJobs[index]!
    try {
      if (claimedJob.kind === EVENT_TITLE_TRANSLATION_JOB_TYPE) {
        const eventSource = eventSourceMap.get(claimedJob.payload.event_id)
        if (!eventSource) {
          throw new Error(`Event ${claimedJob.payload.event_id} does not have a valid source title`)
        }
        const sourceTitle = eventSource.title
        const sourceHash = buildSourceHash(
          resolveTranslationSourceFingerprint({
            locale: claimedJob.payload.locale,
            sourceLabel: 'event title',
            sourceText: sourceTitle,
          }),
        )
        const nextPayload: EventTranslationJobPayload = {
          event_id: claimedJob.payload.event_id,
          locale: claimedJob.payload.locale,
          source_title: sourceTitle,
          source_hash: sourceHash,
          provider_signature: providerSignature,
        }
        if (eventSource.resolved) {
          await completeJob(claimedJob.claimed, nextPayload)
          stats.skippedResolved += 1
          continue
        }

        const currentTranslation = eventMetaMap.get(`${claimedJob.payload.event_id}:${claimedJob.payload.locale}`)
        if (currentTranslation?.is_manual) {
          await completeJob(claimedJob.claimed, nextPayload)
          stats.skippedManual += 1
          continue
        }
        if (currentTranslation?.source_hash === sourceHash) {
          await completeJob(claimedJob.claimed, nextPayload)
          stats.skippedUpToDate += 1
          continue
        }

        pendingJobs.push({
          kind: EVENT_TITLE_TRANSLATION_JOB_TYPE,
          claimed: claimedJob.claimed,
          identity: claimedJob.identity,
          eventId: claimedJob.payload.event_id,
          locale: claimedJob.payload.locale,
          sourceHash,
          sourceText: sourceTitle,
          nextPayload,
        })
        continue
      }

      if (claimedJob.kind === EVENT_RULES_TRANSLATION_JOB_TYPE) {
        const eventSource = eventSourceMap.get(claimedJob.payload.event_id)
        if (!eventSource || !eventSource.rules) {
          throw new Error(`Event ${claimedJob.payload.event_id} does not have valid source Rules`)
        }
        const sourceRules = eventSource.rules
        const sourceHash = buildSourceHash(sourceRules)
        const nextPayload: EventRulesTranslationJobPayload = {
          event_id: claimedJob.payload.event_id,
          locale: claimedJob.payload.locale,
          source_rules: sourceRules,
          source_hash: sourceHash,
          provider_signature: providerSignature,
        }
        if (eventSource.resolved) {
          await completeJob(claimedJob.claimed, nextPayload)
          stats.skippedResolved += 1
          continue
        }
        const currentTranslation = eventRulesMetaMap.get(`${claimedJob.payload.event_id}:${claimedJob.payload.locale}`)
        if (currentTranslation?.is_manual) {
          await completeJob(claimedJob.claimed, nextPayload)
          stats.skippedManual += 1
          continue
        }
        if (currentTranslation?.source_hash === sourceHash) {
          await completeJob(claimedJob.claimed, nextPayload)
          stats.skippedUpToDate += 1
          continue
        }
        pendingJobs.push({
          kind: EVENT_RULES_TRANSLATION_JOB_TYPE,
          eventTitle: eventSource.originalTitle,
          claimed: claimedJob.claimed,
          identity: claimedJob.identity,
          eventId: claimedJob.payload.event_id,
          locale: claimedJob.payload.locale,
          sourceHash,
          sourceText: sourceRules,
          nextPayload,
        })
        continue
      }

      const sourceName = tagSourceMap.get(claimedJob.payload.tag_id)
      if (!sourceName) {
        throw new Error(`Tag ${claimedJob.payload.tag_id} does not have a valid source name`)
      }

      const sourceHash = buildSourceHash(sourceName)
      const nextPayload: TagTranslationJobPayload = {
        tag_id: claimedJob.payload.tag_id,
        locale: claimedJob.payload.locale,
        source_name: sourceName,
        source_hash: sourceHash,
        provider_signature: providerSignature,
      }
      const currentTranslation = tagMetaMap.get(`${claimedJob.payload.tag_id}:${claimedJob.payload.locale}`)
      if (currentTranslation?.is_manual) {
        await completeJob(claimedJob.claimed, nextPayload)
        stats.skippedManual += 1
        continue
      }
      if (currentTranslation?.source_hash === sourceHash) {
        await completeJob(claimedJob.claimed, nextPayload)
        stats.skippedUpToDate += 1
        continue
      }

      pendingJobs.push({
        kind: TAG_NAME_TRANSLATION_JOB_TYPE,
        claimed: claimedJob.claimed,
        identity: claimedJob.identity,
        tagId: claimedJob.payload.tag_id,
        locale: claimedJob.payload.locale,
        sourceHash,
        sourceText: sourceName,
        nextPayload,
      })
    } catch (error) {
      await retryClaimedJob(claimedJob.claimed, claimedJob.identity, error, stats)
    }
  }

  return pendingJobs
}

export async function GET(request: Request) {
  const stats: TranslationJobStats = {
    scanned: 0,
    completed: 0,
    deferred: 0,
    retried: 0,
    failed: 0,
    recoveredStale: 0,
    skippedManual: 0,
    skippedResolved: 0,
    skippedUpToDate: 0,
    timeLimitReached: false,
    errors: [],
  }

  return handleCronRoute({
    request,
    jobName: 'translation-sync',
    handler: async () => {
      const [openRouterSettings, automaticTranslationsEnabled, rulesTranslationsEnabled, enabledLocales] =
        await Promise.all([
          loadOpenRouterProviderSettings(),
          loadAutomaticTranslationsEnabled(),
          loadRulesTranslationsEnabled(),
          loadEnabledLocales(),
        ])
      const enabledTranslationLocales = enabledLocales.filter(isNonDefaultLocale)
      const providerSignature = buildProviderSignature(openRouterSettings.translationModel || openRouterSettings.model)

      if (!openRouterSettings.configured || !openRouterSettings.apiKey) {
        return {
          success: true,
          skipped: true,
          reason: 'OpenRouter is not configured.',
          ...stats,
        }
      }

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

      const now = new Date()
      stats.recoveredStale = await recoverStaleProcessingJobs(
        now,
        automaticTranslationsEnabled,
        rulesTranslationsEnabled,
      )
      const nowIso = now.toISOString()
      const candidates = await fetchCandidateJobs(
        nowIso,
        enabledTranslationLocales,
        automaticTranslationsEnabled,
        rulesTranslationsEnabled,
      )
      const claimedJobs: ClaimedTranslationJob[] = []

      for (const candidate of candidates) {
        if (Date.now() - startedAt >= SYNC_TIME_LIMIT_MS) {
          stats.timeLimitReached = true
          break
        }

        stats.scanned += 1

        let claimed: TranslationJobRow | null = null
        let claimedIdentity: JobIdentity | null = null
        const candidateIdentity = getJobIdentity(candidate)

        try {
          claimed = await claimJob(candidate, nowIso)
          if (!claimed) {
            continue
          }

          if (claimed.job_type === EVENT_TITLE_TRANSLATION_JOB_TYPE) {
            const payload = parseEventJobPayload(claimed.payload, claimed.dedupe_key)
            const identity = {
              targetId: payload.event_id,
              locale: payload.locale,
            }
            claimedIdentity = identity

            claimedJobs.push({
              kind: EVENT_TITLE_TRANSLATION_JOB_TYPE,
              claimed,
              identity,
              payload,
            })
            continue
          }

          if (claimed.job_type === EVENT_RULES_TRANSLATION_JOB_TYPE) {
            const payload = parseEventRulesJobPayload(claimed.payload, claimed.dedupe_key)
            const identity = {
              targetId: payload.event_id,
              locale: payload.locale,
            }
            claimedIdentity = identity

            claimedJobs.push({
              kind: EVENT_RULES_TRANSLATION_JOB_TYPE,
              claimed,
              identity,
              payload,
            })
            continue
          }

          if (claimed.job_type === TAG_NAME_TRANSLATION_JOB_TYPE) {
            const payload = parseTagJobPayload(claimed.payload, claimed.dedupe_key)
            const identity = {
              targetId: String(payload.tag_id),
              locale: payload.locale,
            }
            claimedIdentity = identity

            claimedJobs.push({
              kind: TAG_NAME_TRANSLATION_JOB_TYPE,
              claimed,
              identity,
              payload,
            })
            continue
          }

          throw new Error(`Unsupported translation job type: ${claimed.job_type}`)
        } catch (error) {
          const identity = claimedIdentity ?? (claimed ? getJobIdentity(claimed) : candidateIdentity)

          if (!claimed) {
            pushJobError(stats, candidate.job_type, identity, error)
            stats.failed += 1
            continue
          }

          await retryClaimedJob(claimed, identity, error, stats)
        }
      }

      try {
        const pendingTranslations = await preparePendingTranslationJobs(
          claimedJobs,
          providerSignature,
          stats,
          startedAt,
        )
        await processPendingTranslationJobs(
          pendingTranslations,
          openRouterSettings.translationModel || openRouterSettings.model,
          openRouterSettings.apiKey,
          stats,
          startedAt,
        )
      } catch (error) {
        for (const claimedJob of claimedJobs) {
          await retryClaimedJob(claimedJob.claimed, claimedJob.identity, error, stats)
        }
      }

      if (isTimeLimitReached(startedAt)) {
        stats.timeLimitReached = true
      }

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
