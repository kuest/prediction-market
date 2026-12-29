import { sql } from 'drizzle-orm'

import { db } from '@/lib/drizzle'
import {
  syncMissingOnChainResolvedPayouts,
  updateOutcomePayoutsFromResolutionPrice,
} from '@/lib/resolution-payout-sync'

const JOB_TYPE = 'resolution_payout_reconciliation'
const BATCH_SIZE = 20
const MAX_PAYOUT_ATTEMPTS = 30
const FINALIZATION_JOB_TYPE = 'resolution_event_finalization'
const FINALIZATION_KEY = 'resolution-page'

interface PayoutJob {
  id: string
  dedupe_key: string
  attempts: number
  max_attempts: number
  payload: { eventIds?: string[] }
}

interface PayoutTarget {
  event_id: string
  resolution_price: string | null
  pending: boolean
}

const eligibleCondition = sql`
  c.resolved IS TRUE AND m.is_resolved IS TRUE
  AND c.id ~ '^0x[0-9a-fA-F]{64}$'
  AND EXISTS (SELECT 1 FROM public.allowed_market_creators a WHERE a.wallet_address = lower(c.creator))
  AND EXISTS (SELECT 1 FROM public.outcomes o WHERE o.condition_id = c.id AND o.outcome_index = 0)
  AND EXISTS (SELECT 1 FROM public.outcomes o WHERE o.condition_id = c.id AND o.outcome_index = 1)
`
const missingPayout = sql`
  c.resolution_price IS NULL OR EXISTS (
    SELECT 1 FROM public.outcomes o
    WHERE o.condition_id = c.id AND o.outcome_index IN (0, 1) AND o.payout_value IS NULL
  )
`
const noJob = sql`NOT EXISTS (
  SELECT 1 FROM public.jobs j WHERE j.job_type = ${JOB_TYPE} AND j.dedupe_key = c.id
)`

async function enqueueMissingPayouts() {
  await db.execute(sql`
    INSERT INTO public.jobs (job_type, dedupe_key, payload, max_attempts)
    SELECT ${JOB_TYPE}, candidates.id, jsonb_build_object('eventIds', jsonb_build_array(candidates.event_id)), ${MAX_PAYOUT_ATTEMPTS}
    FROM (
      (
        SELECT c.id, m.event_id FROM public.conditions c
        JOIN public.markets m ON m.condition_id = c.id
        WHERE c.resolution_price IS NULL AND ${eligibleCondition} AND ${noJob}
        ORDER BY c.id LIMIT ${BATCH_SIZE}
      )
      UNION
      (
        SELECT DISTINCT c.id, m.event_id FROM public.outcomes o
        JOIN public.conditions c ON c.id = o.condition_id
        JOIN public.markets m ON m.condition_id = c.id
        WHERE o.payout_value IS NULL AND o.outcome_index IN (0, 1) AND ${eligibleCondition} AND ${noJob}
        ORDER BY c.id LIMIT ${BATCH_SIZE}
      )
    ) candidates
    ORDER BY candidates.id LIMIT ${BATCH_SIZE}
    ON CONFLICT (job_type, dedupe_key) DO NOTHING
  `)
}

async function loadPayoutTarget(conditionId: string) {
  const rows = (await db.execute(sql`
    SELECT m.event_id, c.resolution_price, (${missingPayout}) AS pending
    FROM public.conditions c JOIN public.markets m ON m.condition_id = c.id
    WHERE c.id = ${conditionId} AND ${eligibleCondition}
  `)) as PayoutTarget[]
  return rows[0]
}

async function finishJob(job: PayoutJob) {
  await db.execute(sql`
    DELETE FROM public.jobs WHERE id = ${job.id} AND job_type = ${JOB_TYPE}
  `)
}

async function retryJob(job: PayoutJob, message: string, eventIds: Set<string>) {
  const attempts = job.attempts + 1
  const exhausted = attempts >= job.max_attempts
  if (exhausted && eventIds.size > 0) {
    await stageResolutionFinalization([...eventIds])
  }
  const delayMinutes = Math.min(10 * 2 ** Math.min(attempts - 1, 6), 360)
  await db.execute(sql`
    UPDATE public.jobs
    SET attempts = ${attempts}, available_at = now() + ${delayMinutes} * interval '1 minute',
        last_error = ${message.slice(0, 500)}, status = ${exhausted ? 'failed' : 'pending'}, updated_at = now()
    WHERE id = ${job.id} AND job_type = ${JOB_TYPE}
  `)
  return exhausted
}

async function rememberJobEvent(job: PayoutJob, eventIds: Set<string>, eventId: string) {
  if (eventIds.has(eventId)) {
    return
  }
  eventIds.add(eventId)
  await db.execute(sql`
    UPDATE public.jobs SET payload = ${JSON.stringify({ eventIds: [...eventIds] })}::jsonb
    WHERE id = ${job.id} AND job_type = ${JOB_TYPE}
  `)
}

export async function stageResolutionFinalization(eventIds: string[]) {
  const ids = [...new Set(eventIds.filter(Boolean))]
  if (ids.length === 0) {
    return null
  }
  const rows = (await db.execute(sql`
    INSERT INTO public.jobs (job_type, dedupe_key, payload)
    VALUES (${FINALIZATION_JOB_TYPE}, ${FINALIZATION_KEY}, ${JSON.stringify({ eventIds: ids })}::jsonb)
    ON CONFLICT (job_type, dedupe_key) DO NOTHING RETURNING id
  `)) as { id: string }[]
  if (!rows[0]?.id) {
    throw new Error('Could not stage resolution event finalization')
  }
  return rows[0].id
}

export async function clearResolutionFinalization(id: string) {
  await db.execute(sql`
    DELETE FROM public.jobs WHERE id = ${id} AND job_type = ${FINALIZATION_JOB_TYPE}
  `)
}

export async function recoverResolutionFinalization(finalizeEvents: (eventIds: string[]) => Promise<void>) {
  const rows = (await db.execute(sql`
    SELECT id, payload FROM public.jobs
    WHERE job_type = ${FINALIZATION_JOB_TYPE} AND dedupe_key = ${FINALIZATION_KEY}
  `)) as { id: string; payload: { eventIds: string[] } }[]
  const pending = rows[0]
  if (!pending) {
    return
  }
  await finalizeEvents(pending.payload.eventIds)
  await clearResolutionFinalization(pending.id)
}

export async function reconcilePendingResolutionPayouts(
  deadlineMs: number,
  finalizeEvent: (eventId: string) => Promise<void>,
  errors: { questionId: string; error: string }[],
) {
  if (Date.now() >= deadlineMs) {
    return
  }

  // The resolution cron's existing sync lock also serializes this bounded queue.
  await enqueueMissingPayouts()
  const jobs = (await db.execute(sql`
    SELECT id, dedupe_key, attempts, max_attempts, payload FROM public.jobs
    WHERE job_type = ${JOB_TYPE} AND status = 'pending' AND available_at <= now()
    ORDER BY available_at, id LIMIT ${BATCH_SIZE}
  `)) as PayoutJob[]

  for (const job of jobs) {
    if (Date.now() >= deadlineMs) {
      break
    }

    const eventIds = new Set(job.payload.eventIds ?? [])
    try {
      const target = await loadPayoutTarget(job.dedupe_key)
      if (target) {
        await rememberJobEvent(job, eventIds, target.event_id)
      }

      if (target?.pending) {
        const price = target.resolution_price == null ? null : Number(target.resolution_price)
        if (price === 0 || price === 0.5 || price === 1) {
          await updateOutcomePayoutsFromResolutionPrice(job.dedupe_key, price)
        } else {
          await syncMissingOnChainResolvedPayouts(job.dedupe_key)
        }
        const refreshed = await loadPayoutTarget(job.dedupe_key)
        if (!refreshed || refreshed.pending) {
          const message = 'Payout state is not complete yet'
          if (await retryJob(job, message, eventIds)) {
            errors.push({ questionId: job.dedupe_key, error: message })
            break
          }
          continue
        }
        await rememberJobEvent(job, eventIds, refreshed.event_id)
      }

      // Complete only after invalidation; if payout writes succeeded but execution stopped,
      // the pending job remains claimable even when the market no longer lacks payouts.
      for (const eventId of eventIds) {
        await finalizeEvent(eventId)
      }
      await finishJob(job)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      errors.push({ questionId: job.dedupe_key, error: message })
      if (await retryJob(job, message, eventIds)) {
        break
      }
    }
  }
}
