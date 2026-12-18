import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, mock } from 'bun:test'

import type { Event } from '@/types'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  useQuery: mock(),
  refetch: mock(),
}))

void mock.module('@tanstack/react-query', () => ({
  useQuery: mocks.useQuery,
}))

void mock.module('next-intl', () => ({
  useExtracted: () => (message: string) => message,
  useLocale: () => 'en',
}))

void mock.module('@/components/EventIconImage', () => ({
  default: () => null,
}))

void mock.module('@/i18n/navigation', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))

void mock.module('@/app/[locale]/(platform)/event/[slug]/_hooks/useEventMidPrices', () => ({
  useEventMarketQuotes: () => ({}),
}))

void mock.module('@/app/[locale]/(platform)/event/[slug]/_hooks/useEventLastTrades', () => ({
  useEventLastTrades: () => ({}),
}))

const { default: EventRelated } = await import('@/app/[locale]/(platform)/event/[slug]/_components/EventRelated')

const event = {
  id: 'event-1',
  slug: 'event-1',
  tags: [{ slug: 'politics', name: 'Politics' }],
} as Event

const relatedEvent = {
  id: 'event-2',
  slug: 'event-2',
  title: 'A related event',
  end_date: null,
}

function successfulQuery(events: unknown[]) {
  return {
    data: { events, receivedAt: 0, serverClockOffsetMs: 0 },
    isSuccess: true,
    isPending: false,
    isLoading: false,
    error: null,
    refetch: mocks.refetch,
  }
}

const { default: EventRelatedSkeleton } =
  await import('@/app/[locale]/(platform)/event/[slug]/_components/EventRelatedSkeleton')

describe('EventRelatedSkeleton', () => {
  it.each([
    [true, 1],
    [false, 2],
  ] as const)('matches the row layout with compactTitle=%s', (compactTitle, lines) => {
    const { container } = render(<EventRelatedSkeleton compactTitle={compactTitle} />)
    const skeleton = container.firstElementChild

    expect(skeleton).toHaveAttribute('aria-hidden', 'true')
    expect(skeleton?.children[0]).toHaveClass('size-[42px]')
    expect(skeleton?.children[1]?.children[0]?.children).toHaveLength(lines)
    expect(skeleton?.children[1]?.children[1]).toHaveClass('min-w-13', 'justify-end')
    expect(skeleton).toHaveTextContent('')
  })
})

describe('EventRelated', () => {
  beforeEach(() => {
    mocks.useQuery.mockReset()
  })

  it.each(['desktop', 'mobile'] as const)('hides the section on %s when its initial tag is empty', (placement) => {
    mocks.useQuery.mockReturnValue(successfulQuery([]))
    const { container } = render(<EventRelated event={event} placement={placement} />)

    expect(container).toBeEmptyDOMElement()
  })

  it.each(['desktop', 'mobile'] as const)('does not show a skeleton on the first %s query', (placement) => {
    mocks.useQuery.mockReturnValue({ isPending: true, isLoading: true, refetch: mocks.refetch })
    const { container } = render(<EventRelated event={event} placement={placement} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('shows a skeleton while a clicked tag loads', () => {
    mocks.useQuery.mockImplementation(({ queryKey }: { queryKey: unknown[] }) =>
      queryKey[3] === 'all'
        ? successfulQuery([relatedEvent])
        : { isPending: true, isLoading: true, refetch: mocks.refetch },
    )
    const { container } = render(<EventRelated event={event} placement="desktop" />)

    expect(container.querySelector('.animate-pulse')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Politics' }))
    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(3)
  })

  it('keeps the desktop divider when the initial tag has events', () => {
    mocks.useQuery.mockReturnValue(successfulQuery([relatedEvent]))
    const { container } = render(<EventRelated event={event} placement="desktop" />)

    expect(screen.getByText('A related event')).toBeInTheDocument()
    expect(container.querySelector('.border-dashed')).toBeInTheDocument()
  })

  it('keeps a real request failure distinct from an empty result', () => {
    mocks.useQuery.mockReturnValue({
      isSuccess: false,
      isPending: false,
      isLoading: false,
      error: new Error('network'),
    })
    render(<EventRelated event={event} placement="desktop" />)

    expect(screen.getByText('Failed to fetch related events.')).toBeInTheDocument()
    expect(screen.queryByText('No related events for this tag yet.')).not.toBeInTheDocument()
  })

  it('queries only the selected tag, including when it returns no related events', () => {
    mocks.useQuery.mockReturnValue(successfulQuery([]))
    render(<EventRelated event={event} placement="desktop" />)

    const keys = mocks.useQuery.mock.calls.map(([options]) => options.queryKey)
    expect(keys.length).toBeGreaterThan(0)
    expect(keys.every((key) => key[3] === 'all')).toBe(true)
  })

  it('leaves the tabs usable if a different tag is empty', () => {
    mocks.useQuery.mockImplementation(({ queryKey }: { queryKey: unknown[] }) =>
      successfulQuery(queryKey[3] === 'all' ? [relatedEvent] : []),
    )
    render(<EventRelated event={event} placement="mobile" />)

    fireEvent.click(screen.getByRole('button', { name: 'Politics' }))
    expect(screen.queryByText('A related event')).not.toBeInTheDocument()
    expect(screen.queryByText('No related events for this tag yet.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(screen.getByText('A related event')).toBeInTheDocument()
  })
})
