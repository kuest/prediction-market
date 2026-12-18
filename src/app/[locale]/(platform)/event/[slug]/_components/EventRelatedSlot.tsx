'use client'

import dynamic from 'next/dynamic'

import type { Event } from '@/types'

import { useHasHydrated } from '@/hooks/useHasHydrated'
import { useIsMobile } from '@/hooks/useIsMobile'

const EventRelated = dynamic(() => import('@/app/[locale]/(platform)/event/[slug]/_components/EventRelated'), {
  ssr: false,
})

interface EventRelatedSlotProps {
  event: Event
  placement: 'mobile' | 'desktop'
}

export default function EventRelatedSlot({ event, placement }: EventRelatedSlotProps) {
  const hasHydrated = useHasHydrated()
  const isMobile = useIsMobile()

  if (!hasHydrated || (placement === 'mobile') !== isMobile) {
    return null
  }

  return <EventRelated event={event} placement={placement} />
}
