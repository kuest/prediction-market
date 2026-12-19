'use client'

import { useQuery } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { useEffect, useMemo } from 'react'

import type { Event, EventLiveChartConfig, EventSeriesEntry } from '@/types'

import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/hooks/useIsMobile'
import { isResolvedSeriesEvent } from '@/lib/event-series-navigation'

import { shouldHideEventChart } from '../_utils/EventChartUtils'
import { shouldUseLiveSeriesChart } from '../_utils/eventLiveSeriesChartEligibility'
import EventChartSummary from './EventChartSummary'

const EventChart = dynamic(() => import('./EventChart'), {
  loading: () => <Skeleton className="h-96 w-full" />,
})

const EventLiveSeriesChart = dynamic(() => import('./EventLiveSeriesChart'), {
  loading: () => <Skeleton className="h-96 w-full" />,
})

const MAX_TIMEOUT_MS = 2_147_483_647
// Relative to the close, not to the last request. No polling outside this window.
const ROLLOVER_ATTEMPT_OFFSETS_MS = [0, 10_000, 30_000, 70_000]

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
    const closesAt = Date.parse(event.end_date)
    if (!Number.isFinite(closesAt) || closesAt <= Date.now()) {
      return
    }

    let timer: number
    let cancelled = false
    let attempt = 0

    function scheduleNextAttempt() {
      const offset = ROLLOVER_ATTEMPT_OFFSETS_MS[attempt]
      if (cancelled || offset === undefined) {
        return
      }
      const delay = Math.max(0, closesAt + offset - Date.now())
      timer = window.setTimeout(
        () => {
          if (delay > MAX_TIMEOUT_MS || Date.now() < closesAt + offset) {
            scheduleNextAttempt()
            return
          }
          void refreshNavigation()
        },
        Math.min(delay, MAX_TIMEOUT_MS),
      )
    }

    async function refreshNavigation() {
      if (cancelled) {
        return
      }
      const result = await refetch({ cancelRefetch: false })
      if (cancelled) {
        return
      }
      const hasSuccessor =
        !result.isError &&
        result.data?.some(
          (entry) =>
            entry.slug !== event.slug &&
            !isResolvedSeriesEvent(entry) &&
            Date.parse(entry.end_date ?? '') > Math.max(closesAt, Date.now()),
        )
      if (!hasSuccessor) {
        attempt = ROLLOVER_ATTEMPT_OFFSETS_MS.findIndex(
          (offset, index) => index > attempt && closesAt + offset > Date.now(),
        )
        scheduleNextAttempt()
      }
    }

    scheduleNextAttempt()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [event.end_date, event.slug, event.status, navigationEnabled, refetch])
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
