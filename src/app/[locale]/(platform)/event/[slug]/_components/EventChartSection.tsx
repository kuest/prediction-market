'use client'

import { useQuery } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { useEffect, useMemo } from 'react'

import type { Event, EventLiveChartConfig, EventSeriesEntry } from '@/types'

import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/hooks/useIsMobile'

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
  const navigationEnabled = Boolean(event.series_slug?.trim()) && (Boolean(showLiveChart) || !showSummary)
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
    enabled: navigationEnabled,
    staleTime: 60_000,
    retry: false,
  })
  const { refetch } = navigation
  useEffect(() => {
    if (!navigationEnabled || event.status !== 'active' || !event.end_date) {
      return
    }
    const untilEnd = Date.parse(event.end_date) - Date.now()
    // Long-running series can refetch on focus or on a new visit until the close fits a JS timer.
    if (!Number.isFinite(untilEnd) || untilEnd <= 0 || untilEnd > 2_147_483_647) {
      return
    }
    const timer = window.setTimeout(() => {
      void refetch()
    }, untilEnd)
    return () => window.clearTimeout(timer)
  }, [event.end_date, event.status, navigationEnabled, refetch])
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
