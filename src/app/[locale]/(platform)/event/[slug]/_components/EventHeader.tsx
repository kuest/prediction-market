'use client'

import { useLocale } from 'next-intl'
import { useEffect, useState } from 'react'

import type { EventHeaderTaxonomy, EventHeaderTaxonomyItemData } from '@/lib/event-header-taxonomy'
import type { Event } from '@/types'

import IntentPrefetchLink from '@/app/[locale]/(platform)/_components/IntentPrefetchLink'
import EventBookmark from '@/app/[locale]/(platform)/event/[slug]/_components/EventBookmark'
import EventEmbed from '@/app/[locale]/(platform)/event/[slug]/_components/EventEmbed'
import EventShare from '@/app/[locale]/(platform)/event/[slug]/_components/EventShare'
import EventIconImage from '@/components/EventIconImage'
import { resolveCryptoCadenceEventPresentation } from '@/lib/crypto-cadence-event'
import { cn } from '@/lib/utils'

interface EventHeaderProps {
  event: Event
  taxonomy: EventHeaderTaxonomy | null
}

function useScrollPastThreshold(threshold: number) {
  const [scrolled, setScrolled] = useState(false)

  useEffect(
    function trackScrollPastThreshold() {
      function handleWindowScroll() {
        setScrolled(window.scrollY > threshold)
      }

      window.addEventListener('scroll', handleWindowScroll)
      return function removeWindowScrollListener() {
        window.removeEventListener('scroll', handleWindowScroll)
      }
    },
    [threshold],
  )

  return scrolled
}

function EventHeaderTaxonomyItem({ href, label, className }: EventHeaderTaxonomyItemData & { className?: string }) {
  if (href) {
    return (
      <IntentPrefetchLink
        href={href}
        className={cn('block truncate transition-colors hover:text-foreground', className)}
        title={label}
      >
        {label}
      </IntentPrefetchLink>
    )
  }

  return (
    <span className={cn('block truncate', className)} title={label}>
      {label}
    </span>
  )
}

export default function EventHeader({ event, taxonomy }: EventHeaderProps) {
  const scrolled = useScrollPastThreshold(20)
  const locale = useLocale()
  const cryptoCadencePresentation = resolveCryptoCadenceEventPresentation(event, locale)

  return (
    <div
      className={cn('relative z-10 -mx-4 flex items-center gap-3 px-4 transition-all ease-in-out', {
        'sticky top-0 bg-background py-3 pr-6 lg:top-28 lg:translate-y-1': scrolled,
      })}
    >
      {scrolled && <span className="pointer-events-none absolute inset-x-4 bottom-0 border-b" />}
      <div className="relative z-10 flex flex-1 items-center gap-2 lg:gap-4">
        <div
          className={cn('shrink-0 rounded-sm transition-all ease-in-out', scrolled ? 'size-10' : 'size-10 lg:size-16')}
        >
          <EventIconImage
            src={event.icon_url}
            alt={event.creator || 'Market creator'}
            sizes={scrolled ? '40px' : '(min-width: 1024px) 64px, 40px'}
            containerClassName="size-full rounded-sm"
          />
        </div>

        <div
          className={cn(
            'flex min-w-0 flex-1 flex-col items-start transition-all ease-in-out',
            scrolled ? 'justify-center gap-0' : 'justify-start gap-0.5',
          )}
        >
          {!cryptoCadencePresentation && taxonomy && (
            <div
              className={cn(
                `flex max-w-full min-w-0 items-center gap-1 overflow-hidden text-muted-foreground transition-all ease-in-out`,
                scrolled
                  ? 'pointer-events-none max-h-0 -translate-y-1 opacity-0'
                  : 'max-h-6 translate-y-0 text-xs opacity-100 lg:text-sm',
              )}
              aria-hidden={scrolled}
            >
              <EventHeaderTaxonomyItem
                {...taxonomy.category}
                className={taxonomy.subcategory ? 'min-w-0' : 'max-w-full min-w-0'}
              />

              {taxonomy.subcategory && (
                <>
                  <span className="shrink-0" aria-hidden>
                    ·
                  </span>
                  <EventHeaderTaxonomyItem {...taxonomy.subcategory} className="min-w-0 flex-1" />
                </>
              )}
            </div>
          )}

          <h1
            className={cn(
              'min-w-0 leading-tight! font-semibold text-pretty transition-all ease-in-out',
              scrolled ? 'text-sm lg:text-base' : 'text-xl lg:text-2xl',
            )}
          >
            {cryptoCadencePresentation?.title ?? event.title}
          </h1>

          {cryptoCadencePresentation?.subtitle && (
            <div
              className={cn(
                'max-w-full truncate text-muted-foreground transition-all ease-in-out',
                scrolled
                  ? 'pointer-events-none max-h-0 -translate-y-1 opacity-0'
                  : 'max-h-6 translate-y-0 text-xs opacity-100 lg:text-sm',
              )}
              aria-hidden={scrolled}
            >
              {cryptoCadencePresentation.subtitle}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3 text-foreground">
        <EventEmbed event={event} />
        <EventShare event={event} />
        <EventBookmark event={event} />
      </div>
    </div>
  )
}
