import type { Route } from 'next'

import { ArrowRightIcon } from 'lucide-react'
import { useExtracted } from 'next-intl'

import type { Event, PublicProfile, SearchLoadingStates, SearchResultItems } from '@/types'

import EventIconImage from '@/components/EventIconImage'
import ProfileLink from '@/components/ProfileLink'
import { buttonVariants } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent } from '@/components/ui/tabs'
import { usePlatformSearchNavigation } from '@/hooks/usePlatformSearchNavigation'
import { saveRecentSearchEvent } from '@/hooks/useRecentSearchEvents'
import { Link } from '@/i18n/navigation'
import { resolveEventPagePath } from '@/lib/events-routing'
import { buildSearchCategoryMatches, resolvePredictionResultsHref } from '@/lib/prediction-search'
import { cn } from '@/lib/utils'

import { SearchTabs } from './SearchTabs'

const EVENT_RESULTS_DROPDOWN_LIMIT = 5

interface SearchResultsProps {
  results: SearchResultItems
  isLoading: SearchLoadingStates
  activeTab: 'events' | 'profiles'
  query: string
  onHrefNavigate?: (href: Route) => void
  onResultClick: () => void
  onTabChange: (tab: 'events' | 'profiles') => void
}

export function SearchResults({
  results,
  isLoading,
  activeTab,
  query,
  onHrefNavigate,
  onResultClick,
  onTabChange,
}: SearchResultsProps) {
  const t = useExtracted()
  const { events, profiles } = results

  const showTabs = query.length >= 2

  if (isLoading.events && isLoading.profiles && events.length === 0 && profiles.length === 0) {
    return (
      <Tabs
        value={activeTab}
        onValueChange={(value) => onTabChange(value as 'events' | 'profiles')}
        className={cn(
          `absolute inset-x-0 top-full z-50 mt-0 w-full rounded-lg rounded-t-none border border-t-0 bg-background shadow-lg`,
        )}
      >
        {showTabs && <SearchTabs activeTab={activeTab} isLoading={isLoading} />}
        <TabsContent value={activeTab} className="mt-0 flex items-center justify-center p-4">
          <Spinner className="size-4 text-muted-foreground" />
          <span className="ml-2 text-sm text-muted-foreground">{t('Searching...')}</span>
        </TabsContent>
      </Tabs>
    )
  }

  if (query.length < 2 && !isLoading.events && !isLoading.profiles) {
    return null
  }

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => onTabChange(value as 'events' | 'profiles')}
      data-testid="search-results"
      className={cn(
        `absolute inset-x-0 top-full z-50 mt-0 rounded-lg rounded-t-none border border-t-0 bg-background shadow-lg`,
      )}
    >
      {showTabs && <SearchTabs activeTab={activeTab} isLoading={isLoading} />}

      <div className="max-h-96 overflow-y-auto">
        <TabsContent value="events" className="mt-0">
          {isLoading.events && events.length === 0 ? (
            <div className="flex items-center justify-center p-4">
              <Spinner className="size-4 text-muted-foreground" />
              <span className="ml-2 text-sm text-muted-foreground">{t('Searching events...')}</span>
            </div>
          ) : (
            <EventResults
              events={events}
              query={query}
              isLoading={isLoading.events}
              onHrefNavigate={onHrefNavigate}
              onResultClick={onResultClick}
            />
          )}
        </TabsContent>

        <TabsContent value="profiles" className="mt-0">
          <ProfileResults
            profiles={profiles}
            isLoading={isLoading.profiles}
            query={query}
            onResultClick={onResultClick}
          />
        </TabsContent>
      </div>
    </Tabs>
  )
}

interface EventResultsProps {
  events: Event[]
  query: string
  isLoading: boolean
  onHrefNavigate?: (href: Route) => void
  onResultClick: () => void
}

function EventResults({ events, query, isLoading, onHrefNavigate, onResultClick }: EventResultsProps) {
  const t = useExtracted()
  const tags = usePlatformSearchNavigation()
  const categories = buildSearchCategoryMatches(tags, query)
  const allResultsHref = resolvePredictionResultsHref(query, categories) as Route | null
  const visibleEvents = events.slice(0, EVENT_RESULTS_DROPDOWN_LIMIT)

  function navigateToHref(href: Route) {
    if (onHrefNavigate) {
      onHrefNavigate(href)
      return
    }

    onResultClick()
  }

  if (events.length === 0 && categories.length === 0 && !allResultsHref && !isLoading && query.length >= 2) {
    return <div className="p-4 text-center text-sm text-muted-foreground">{t('No events found')}</div>
  }

  return (
    <div className="flex flex-col">
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-2 border-b px-3 py-2">
          {categories.map((category) =>
            onHrefNavigate ? (
              <button
                key={category.href}
                type="button"
                onClick={() => navigateToHref(category.href as Route)}
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'rounded-lg')}
              >
                <span className="truncate">{category.label}</span>
              </button>
            ) : (
              <Link
                key={category.href}
                href={category.href}
                onClick={onResultClick}
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), `rounded-lg`)}
              >
                <span className="truncate">{category.label}</span>
              </Link>
            ),
          )}
        </div>
      )}

      {events.length === 0 && !isLoading && query.length >= 2 && (
        <div className="p-4 text-center text-sm text-muted-foreground">{t('No events found')}</div>
      )}

      {visibleEvents.map((result) => {
        const isResolvedEvent = result.status === 'resolved'
        const eventHref = resolveEventPagePath(result) as Route

        function persistRecentEvent() {
          saveRecentSearchEvent({
            id: result.id,
            href: eventHref,
            title: result.title,
            iconUrl: result.icon_url?.trim() ?? '',
          })
        }

        const resultContent = (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <div className="size-8 shrink-0 overflow-hidden rounded-sm">
                <EventIconImage
                  src={result.icon_url}
                  alt={result.title}
                  sizes="32px"
                  containerClassName={cn('size-full', isResolvedEvent && 'opacity-65')}
                />
              </div>

              <div className="min-w-0 flex-1">
                <h3
                  className={cn(
                    'truncate text-sm font-medium',
                    isResolvedEvent ? 'text-muted-foreground' : `text-foreground`,
                  )}
                >
                  {result.title}
                </h3>
              </div>
            </div>

            <div className="flex flex-col items-end text-right">
              <span className={cn('text-lg font-bold', isResolvedEvent ? 'text-muted-foreground' : 'text-foreground')}>
                {result.markets[0].probability.toFixed(0)}%
              </span>
            </div>
          </>
        )

        return onHrefNavigate ? (
          <button
            key={`${result.id}-${result.slug}`}
            type="button"
            onClick={() => {
              persistRecentEvent()
              navigateToHref(eventHref)
            }}
            data-testid="search-result-item"
            className={cn('flex w-full items-center justify-between p-3 text-left transition-colors hover:bg-accent', {
              'last:rounded-b-lg': !allResultsHref,
            })}
          >
            {resultContent}
          </button>
        ) : (
          <Link
            key={`${result.id}-${result.slug}`}
            href={eventHref}
            onClick={() => {
              persistRecentEvent()
              onResultClick()
            }}
            data-testid="search-result-item"
            className={cn('flex items-center justify-between p-3 transition-colors hover:bg-accent', {
              'last:rounded-b-lg': !allResultsHref,
            })}
          >
            {resultContent}
          </Link>
        )
      })}

      {allResultsHref &&
        (onHrefNavigate ? (
          <button
            type="button"
            onClick={() => navigateToHref(allResultsHref)}
            className={cn(
              `flex w-full items-center justify-between gap-2 rounded-b-lg border-t p-3 text-left text-sm font-medium text-primary transition-colors hover:bg-accent hover:text-primary`,
            )}
          >
            <span>{t('See all results')}</span>
            <ArrowRightIcon className="size-4" />
          </button>
        ) : (
          <Link
            href={allResultsHref}
            onClick={onResultClick}
            className={cn(
              `flex items-center justify-between gap-2 rounded-b-lg border-t p-3 text-sm font-medium text-primary transition-colors hover:bg-accent hover:text-primary`,
            )}
          >
            <span>{t('See all results')}</span>
            <ArrowRightIcon className="size-4" />
          </Link>
        ))}
    </div>
  )
}

interface ProfileResultsProps {
  profiles: PublicProfile[]
  isLoading: boolean
  query: string
  onResultClick: () => void
}

function formatProfileJoinedAt(value: unknown) {
  if (value instanceof Date) {
    return value.toISOString()
  }
  return typeof value === 'string' ? value : ''
}

function ProfileResults({ profiles, isLoading, query, onResultClick }: ProfileResultsProps) {
  const t = useExtracted()

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-4">
        <Spinner className="size-4 text-muted-foreground" />
        <span className="ml-2 text-sm text-muted-foreground">{t('Searching...')}</span>
      </div>
    )
  }

  if (profiles.length === 0 && query.length >= 2) {
    return <div className="p-4 text-center text-sm text-muted-foreground">{t('No profiles found')}</div>
  }

  if (profiles.length === 0) {
    return null
  }

  return (
    <div className="max-h-96 overflow-y-auto">
      {profiles.map((profile) => (
        <div
          key={`${profile.address}-${profile.username}`}
          onClick={onResultClick}
          className="relative cursor-pointer px-3 transition-colors last:rounded-b-lg hover:bg-accent"
        >
          <ProfileLink
            user={{
              address: profile.deposit_wallet_address!,
              deposit_wallet_address: profile.deposit_wallet_address,
              username: profile.username,
              image: profile.image,
            }}
            joinedAt={formatProfileJoinedAt(profile.created_at)}
            usernameClassName="after:absolute after:inset-0 after:content-['']"
          />
        </div>
      ))}
    </div>
  )
}
