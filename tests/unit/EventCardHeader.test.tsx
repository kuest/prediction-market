import type { AnchorHTMLAttributes } from 'react'

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, mock } from 'bun:test'

import EventCardHeader from '@/app/[locale]/(platform)/(home)/_components/EventCardHeader'

void mock.module('next-intl', () => ({
  useExtracted: () => (message: string) => message,
}))

void mock.module('@/i18n/navigation', () => ({
  Link: function MockLink({
    children,
    href,
    prefetch,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean | 'auto' }) {
    return (
      <a href={href} data-prefetch={String(prefetch)} {...props}>
        {children}
      </a>
    )
  },
}))

void mock.module('@/components/EventIconImage', () => ({
  default: () => <span data-testid="event-icon" />,
}))

const EVENT = {
  id: 'event-1',
  slug: 'highest-temperature-sao-paulo',
  title: 'Highest temperature in Sao Paulo on June 9?',
  creator: 'Kuest',
  icon_url: null,
  status: 'active',
  markets: [
    {
      condition_id: 'market-1',
      is_resolved: false,
      condition: {
        resolved: false,
      },
    },
  ],
  tags: [],
} as any

describe('eventCardHeader', () => {
  it('clamps multi-market event titles to two lines', () => {
    render(
      <EventCardHeader event={EVENT} title={EVENT.title} isSingleMarket={false} roundedPrimaryDisplayChance={null} />,
    )

    expect(screen.getByRole('heading', { name: EVENT.title })).toHaveClass('line-clamp-2')
  })

  it.each([fireEvent.mouseEnter, fireEvent.focus])('starts prefetching only after navigation intent', (showIntent) => {
    render(
      <EventCardHeader event={EVENT} title={EVENT.title} isSingleMarket={false} roundedPrimaryDisplayChance={null} />,
    )
    const link = screen.getByRole('link', { name: EVENT.title })
    expect(link).toHaveAttribute('data-prefetch', 'false')
    showIntent(link)
    expect(link).toHaveAttribute('data-prefetch', 'true')
  })

  it('hides the chance block for single-market cards without quotes or trades', () => {
    render(
      <EventCardHeader
        event={EVENT}
        title={EVENT.title}
        isSingleMarket
        primaryMarket={
          {
            ...EVENT.markets[0],
            volume: 0,
            volume_24h: 0,
            outcomes: [],
            condition: {
              resolved: false,
              volume: 0,
            },
          } as any
        }
        roundedPrimaryDisplayChance={null}
      />,
    )

    expect(screen.queryByText('—')).not.toBeInTheDocument()
    expect(screen.queryByText('chance')).not.toBeInTheDocument()
  })
})
