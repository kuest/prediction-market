import { and, eq } from 'drizzle-orm'
import { connection, NextResponse } from 'next/server'

import type { EventSeriesEntry } from '@/types'

import { EventRepository } from '@/lib/db/queries/event'
import { events } from '@/lib/db/schema/events/tables'
import { db } from '@/lib/drizzle'
import { selectInitialSeriesEvents } from '@/lib/event-series-navigation'

export async function GET(request: Request) {
  await connection()
  const { searchParams } = new URL(request.url)
  const eventSlug = searchParams.get('eventSlug')?.trim() ?? ''
  if (!eventSlug || eventSlug.length > 512) {
    return NextResponse.json({ error: 'A valid eventSlug is required' }, { status: 400 })
  }

  try {
    const [event] = await db
      .select({
        id: events.id,
        slug: events.slug,
        series_slug: events.series_slug,
        status: events.status,
        end_date: events.end_date,
        resolved_at: events.resolved_at,
        created_at: events.created_at,
      })
      .from(events)
      .where(and(eq(events.slug, eventSlug), eq(events.is_hidden, false)))
      .limit(1)

    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }

    const seriesSlug = event.series_slug?.trim()
    if (!seriesSlug) {
      return NextResponse.json([], { headers: { 'Cache-Control': 'no-store' } })
    }

    const navigation = searchParams.get('view') === 'navigation'
    const { data, error } = navigation
      ? await EventRepository.getSeriesEventsBySeriesSlug(seriesSlug, { mode: 'navigation', currentSlug: eventSlug })
      : await EventRepository.getSeriesEventsBySeriesSlug(seriesSlug)
    if (error) {
      throw error
    }

    const seriesEvents = data ?? []
    let result = seriesEvents
    if (navigation) {
      const initial = selectInitialSeriesEvents(seriesEvents, eventSlug)
      if (initial.some((entry) => entry.slug === eventSlug)) {
        result = initial
      } else {
        const current: EventSeriesEntry = {
          id: event.id,
          slug: event.slug,
          status: event.status as EventSeriesEntry['status'],
          end_date: event.end_date?.toISOString() ?? null,
          resolved_at: event.resolved_at?.toISOString() ?? null,
          created_at: event.created_at.toISOString(),
        }
        result = [current, ...initial]
      }
    }
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Failed to load event series history', error)
    return NextResponse.json({ error: 'Failed to load event series history' }, { status: 500 })
  }
}
