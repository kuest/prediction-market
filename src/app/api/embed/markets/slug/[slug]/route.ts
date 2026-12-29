import { eq } from 'drizzle-orm'
import { unstable_rethrow } from 'next/navigation'
import { NextResponse } from 'next/server'

import { buildEmbedMarket, withEmbedCors } from '@/app/api/embed/_utils'
import { DEFAULT_ERROR_MESSAGE } from '@/lib/constants'
import { EventRepository } from '@/lib/db/queries/event'
import { logDatabaseQueryError } from '@/lib/db/utils/query-error'
import { db } from '@/lib/drizzle'
import { EVENT_NOT_FOUND } from '@/lib/event-page-cache'

export async function OPTIONS() {
  return withEmbedCors(new NextResponse(null, { status: 204 }))
}

export async function GET(_: Request, { params }: { params: Promise<{ slug: string }> }) {
  const startedAt = performance.now()
  try {
    const { slug } = await params
    const marketRecord = await db.query.markets.findFirst({
      where: { RAW: (table) => eq(table.slug, slug) },
      with: {
        event: {
          columns: {
            slug: true,
          },
        },
      },
    })

    if (!marketRecord?.event?.slug) {
      return withEmbedCors(NextResponse.json({ error: 'Market not found' }, { status: 404 }))
    }

    const { data: event, error } = await EventRepository.getEventBySlug(marketRecord.event.slug)
    if (error !== EVENT_NOT_FOUND && (error || !event)) {
      return withEmbedCors(NextResponse.json({ error: DEFAULT_ERROR_MESSAGE }, { status: 503 }))
    }
    if (!event) {
      return withEmbedCors(NextResponse.json({ error: 'Market not found' }, { status: 404 }))
    }

    const market = event.markets.find((item) => item.slug === slug)
    if (!market) {
      return withEmbedCors(NextResponse.json({ error: 'Market not found' }, { status: 404 }))
    }

    return withEmbedCors(NextResponse.json(buildEmbedMarket(market, event)))
  } catch (error) {
    unstable_rethrow(error)
    logDatabaseQueryError(error, 'market embed', performance.now() - startedAt)
    return withEmbedCors(NextResponse.json({ error: DEFAULT_ERROR_MESSAGE }, { status: 503 }))
  }
}
