import { unstable_rethrow } from 'next/navigation'
import { NextResponse } from 'next/server'

import { DEFAULT_ERROR_MESSAGE } from '@/lib/constants'
import { EventRepository } from '@/lib/db/queries/event'
import { logDatabaseQueryError } from '@/lib/db/utils/query-error'
import { EVENT_NOT_FOUND } from '@/lib/event-page-cache'

function normalizeId(value?: string | null) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const { searchParams } = new URL(request.url)
  const conditionId = searchParams.get('conditionId')?.trim()

  if (!conditionId) {
    return NextResponse.json({ error: 'Missing conditionId.' }, { status: 400 })
  }

  const startedAt = performance.now()
  try {
    const { data, error } = await EventRepository.getEventMarketMetadata(slug, conditionId)
    if (error === EVENT_NOT_FOUND) {
      return NextResponse.json({ error: 'Event not found.' }, { status: 404 })
    }
    if (error || !data) {
      return NextResponse.json({ error: DEFAULT_ERROR_MESSAGE }, { status: 503 })
    }
    const market = data.find((item) => normalizeId(item.condition_id) === normalizeId(conditionId))
    if (!market) {
      return NextResponse.json({ error: 'Market not found.' }, { status: 404 })
    }

    return NextResponse.json({ data: market })
  } catch (error) {
    unstable_rethrow(error)
    logDatabaseQueryError(error, 'event market metadata', performance.now() - startedAt)
    return NextResponse.json({ error: DEFAULT_ERROR_MESSAGE }, { status: 503 })
  }
}
