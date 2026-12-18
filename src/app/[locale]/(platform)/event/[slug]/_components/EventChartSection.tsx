'use client'

import { useQuery } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { useMemo } from 'react'

import type { Event, EventLiveChartConfig, EventSeriesEntry } from '@/types'

import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/hooks/useIsMobile'
import { isFinalEventPageStatus } from '@/lib/event-page-cache'

import { shouldHideEventChart } from '../_utils/EventChartUtils'
import { shouldUseLiveSeriesChart } from '../_utils/eventLiveSeriesChartEligibility'
import EventChartSummary from './EventChartSummary'

const EventChart = dynamic(() => import('./EventChart'), {
  loading: () => <Skeleton className="h-96 w-full" />,
})

const EventLiveSeriesChart = dynamic(() => import('./EventLiveSeriesChart'), {
  loading: () => <Skeleton className="h-96 w-full" />,
})

interface EventChartSectionProps {
  event: Event
  seriesEvents?: EventSeriesEntry[]
  liveChartConfig?: EventLiveChartConfig | null
  forceVisible?: boolean
  isSingleMarketOverride?: boolean
}

export default function EventChartSection({
  event,
  seriesEvents = [],
  liveChartConfig = null,
  forceVisible = false,
  isSingleMarketOverride,
}: EventChartSectionProps) {
  const isMobile = useIsMobile()
  const showSummary = shouldHideEventChart(event, { forceVisible, isSingleMarket: isSingleMarketOverride })
  const showLiveChart = liveChartConfig && shouldUseLiveSeriesChart(event, liveChartConfig)
  const navigation = useQuery<EventSeriesEntry[]>({
    queryKey: ['event-series-navigation', event.slug],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ eventSlug: event.slug, view: 'navigation' })
      const response = await fetch(`/api/events/series?${params}`, { signal })
      if (!response.ok) {
        throw new Error('Failed to load event series navigation')
      }
      return response.json()
    },
    enabled:
      Boolean(event.series_slug) && isFinalEventPageStatus(event.status) && (Boolean(showLiveChart) || !showSummary),
    staleTime: 60_000,
    retry: false,
  })
  const navigationEvents = useMemo(() => {
    if (!navigation.data) {
      return seriesEvents
    }
    const currentEvent = seriesEvents.find((entry) => entry.slug === event.slug)
    if (currentEvent && !navigation.data.some((entry) => entry.slug === currentEvent.slug)) {
      return [currentEvent, ...navigation.data]
    }
    return navigation.data
  }, [event.slug, navigation.data, seriesEvents])

  if (showLiveChart) {
    return (
      <EventLiveSeriesChart
        event={event}
        isMobile={isMobile}
        seriesEvents={navigationEvents}
        config={liveChartConfig}
      />
    )
  }

  if (showSummary) {
    return <EventChartSummary event={event} />
  }

  return (
    <EventChart
      event={event}
      isMobile={isMobile}
      seriesEvents={navigationEvents}
      forceVisible={forceVisible}
      isSingleMarketOverride={isSingleMarketOverride}
    />
  )
}
