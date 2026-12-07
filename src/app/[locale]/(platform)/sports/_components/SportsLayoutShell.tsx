'use client'

import type { Route } from 'next'
import type { ReactNode } from 'react'

import { Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react'

import type { SportsMenuEntry } from '@/lib/sports-menu-types'
import type { SportsVertical } from '@/lib/sports-vertical'

import SportsSidebarMenu from '@/app/[locale]/(platform)/sports/_components/SportsSidebarMenu'
import { usePathname, useRouter } from '@/i18n/navigation'
import { normalizeAliasKey } from '@/lib/sports-slug-mapping'
import { getSportsVerticalConfig } from '@/lib/sports-vertical'
import { cn } from '@/lib/utils'

interface SportsLayoutShellProps {
  children: ReactNode
  vertical?: SportsVertical
  sportsCountsBySlug?: Record<string, number>
  sportsMenuEntries: SportsMenuEntry[]
  canonicalSlugByAliasKey: Record<string, string>
  h1TitleBySlug: Record<string, string>
  sectionsBySlug: Record<string, { gamesEnabled: boolean; propsEnabled: boolean }>
}

interface SportsPathContext {
  isEventRoute: boolean
  mode: 'all' | 'live' | 'soon' | 'futures'
  activeTagSlug: string | null
  sportSlug: string | null
  section: 'games' | 'props' | null
  title: string
}

function resolveCanonicalSlugFromAlias(
  canonicalSlugByAliasKey: Record<string, string>,
  alias: string | null | undefined,
) {
  const aliasKey = normalizeAliasKey(alias)
  if (!aliasKey) {
    return null
  }

  return canonicalSlugByAliasKey[aliasKey] ?? null
}

function resolveMenuLabelByHref(menuEntries: SportsMenuEntry[], href: string) {
  for (const entry of menuEntries) {
    if (entry.type === 'link' && entry.href === href) {
      return entry.label
    }

    if (entry.type === 'group') {
      const link = entry.links.find((linkEntry) => linkEntry.href === href)
      if (link) {
        return link.label
      }
    }
  }

  return ''
}

function getSportsPathContext(params: {
  vertical: SportsVertical
  pathname: string
  menuEntries: SportsMenuEntry[]
  canonicalSlugByAliasKey: Record<string, string>
  h1TitleBySlug: Record<string, string>
}): SportsPathContext {
  const { vertical, pathname, menuEntries, canonicalSlugByAliasKey, h1TitleBySlug } = params
  const verticalConfig = getSportsVerticalConfig(vertical)
  const segments = pathname
    .split('/')
    .map((segment) => segment.trim().toLowerCase())
    .filter(Boolean)

  if (segments[0] !== vertical) {
    return {
      isEventRoute: false,
      mode: 'all',
      activeTagSlug: null,
      sportSlug: null,
      section: null,
      title: '',
    }
  }

  const [_, second, third] = segments

  if (!second) {
    return {
      isEventRoute: false,
      mode: 'all',
      activeTagSlug: null,
      sportSlug: null,
      section: null,
      title: '',
    }
  }

  if (second === 'live') {
    return {
      isEventRoute: false,
      mode: 'live',
      activeTagSlug: null,
      sportSlug: null,
      section: null,
      title: resolveMenuLabelByHref(menuEntries, verticalConfig.livePath),
    }
  }

  if (second === 'soon') {
    return {
      isEventRoute: false,
      mode: 'soon',
      activeTagSlug: null,
      sportSlug: null,
      section: null,
      title: resolveMenuLabelByHref(menuEntries, `/${vertical}/soon`),
    }
  }

  if (second === verticalConfig.futurePathSegment) {
    const canonicalSportSlug = resolveCanonicalSlugFromAlias(canonicalSlugByAliasKey, third)
    const futureTitle = resolveMenuLabelByHref(menuEntries, verticalConfig.futurePath)

    return {
      isEventRoute: false,
      mode: 'futures',
      activeTagSlug: canonicalSportSlug,
      sportSlug: canonicalSportSlug,
      section: null,
      title: canonicalSportSlug ? (h1TitleBySlug[canonicalSportSlug] ?? '') : futureTitle,
    }
  }

  const canonicalSportSlug = resolveCanonicalSlugFromAlias(canonicalSlugByAliasKey, second)
  const section = third === 'props' ? 'props' : 'games'
  const isListRoute = third === 'games' || third === 'props' || third === undefined

  if (isListRoute) {
    return {
      isEventRoute: false,
      mode: 'all',
      activeTagSlug: canonicalSportSlug,
      sportSlug: canonicalSportSlug,
      section,
      title: h1TitleBySlug[canonicalSportSlug ?? ''] ?? '',
    }
  }

  return {
    isEventRoute: true,
    mode: 'all',
    activeTagSlug: canonicalSportSlug,
    sportSlug: canonicalSportSlug,
    section: null,
    title: h1TitleBySlug[canonicalSportSlug ?? ''] ?? '',
  }
}

function useSportsPathContext({
  vertical,
  pathname,
  sportsMenuEntries,
  canonicalSlugByAliasKey,
  h1TitleBySlug,
}: {
  vertical: SportsVertical
  pathname: string
  sportsMenuEntries: SportsMenuEntry[]
  canonicalSlugByAliasKey: Record<string, string>
  h1TitleBySlug: Record<string, string>
}) {
  return useMemo(
    () =>
      getSportsPathContext({
        vertical,
        pathname,
        menuEntries: sportsMenuEntries,
        canonicalSlugByAliasKey,
        h1TitleBySlug,
      }),
    [vertical, pathname, sportsMenuEntries, canonicalSlugByAliasKey, h1TitleBySlug],
  )
}

function useCenterPaneWheelRouting(useIndependentColumns: boolean) {
  useEffect(
    function routeWheelToSportsCenterPane() {
      if (typeof window === 'undefined' || !useIndependentColumns) {
        return
      }

      function handleWindowWheel(event: WheelEvent) {
        if (window.innerWidth < 1200 || event.defaultPrevented || event.ctrlKey || event.metaKey) {
          return
        }

        const target = event.target
        if (!(target instanceof Element)) {
          return
        }

        if (target.closest('[data-sports-scroll-pane="sidebar"]')) {
          return
        }

        if (target.closest('[data-sports-scroll-pane="aside"]')) {
          return
        }

        if (target.closest('[data-sports-scroll-pane="center"]')) {
          return
        }

        // Allow native wheel behavior for overlays/dropdowns rendered outside sports panes
        if (target.closest('[data-sports-wheel-ignore="true"]')) {
          return
        }

        const centerPane = document.querySelector<HTMLElement>('[data-sports-scroll-pane="center"]')
        if (!centerPane || centerPane.scrollHeight <= centerPane.clientHeight + 1) {
          return
        }

        const maxCenterScrollTop = centerPane.scrollHeight - centerPane.clientHeight
        const canScrollCenterPane =
          (event.deltaY > 0 && centerPane.scrollTop < maxCenterScrollTop - 1) ||
          (event.deltaY < 0 && centerPane.scrollTop > 1)
        if (!canScrollCenterPane) {
          return
        }

        event.preventDefault()
        centerPane.scrollBy({
          top: event.deltaY,
          left: 0,
          behavior: 'auto',
        })
      }

      window.addEventListener('wheel', handleWindowWheel, { passive: false })

      return function removeWheelRoutingListener() {
        window.removeEventListener('wheel', handleWindowWheel)
      }
    },
    [useIndependentColumns],
  )
}

function SportsPathnameSync({ onPathname }: { onPathname: (pathname: string) => void }) {
  const pathname = usePathname()

  useLayoutEffect(() => {
    onPathname(pathname)
  }, [onPathname, pathname])

  return null
}

export default function SportsLayoutShell({
  children,
  vertical = 'sports',
  sportsCountsBySlug = {},
  sportsMenuEntries,
  canonicalSlugByAliasKey,
  h1TitleBySlug,
  sectionsBySlug,
}: SportsLayoutShellProps) {
  const router = useRouter()
  const verticalConfig = getSportsVerticalConfig(vertical)
  const [pathname, setPathname] = useState<string>(verticalConfig.basePath)
  const context = useSportsPathContext({
    vertical,
    pathname,
    sportsMenuEntries,
    canonicalSlugByAliasKey,
    h1TitleBySlug,
  })

  const sectionConfig = context.sportSlug ? sectionsBySlug[context.sportSlug] : null
  const showSportSectionPills =
    context.mode === 'all' &&
    Boolean(context.sportSlug) &&
    !context.isEventRoute &&
    Boolean(sectionConfig?.gamesEnabled && sectionConfig?.propsEnabled)
  const useIndependentColumns =
    !context.isEventRoute &&
    (context.mode === 'live' || context.mode === 'soon' || (context.mode === 'all' && context.section === 'games'))
  const headerInsideGamesCenter = useIndependentColumns
  const showShellHeader = !headerInsideGamesCenter
  const showTitle = Boolean(context.title) && !context.isEventRoute
  const activeSection = context.section ?? 'games'
  const shouldConstrainHeaderToCenterColumn = activeSection === 'games'
  const centerColumnHeaderClass = shouldConstrainHeaderToCenterColumn ? 'min-[1200px]:max-w-[calc(100%-22.75rem)]' : ''

  useCenterPaneWheelRouting(useIndependentColumns)

  return (
    <main
      className={cn(
        'relative isolate z-0 container py-4',
        useIndependentColumns && 'min-[1200px]:h-[calc(100dvh-7.25rem)] min-[1200px]:overflow-hidden',
      )}
    >
      <Suspense fallback={null}>
        <SportsPathnameSync onPathname={setPathname} />
      </Suspense>
      <div
        className={cn(
          `relative w-full min-[1200px]:grid min-[1200px]:grid-cols-[190px_minmax(0,1fr)] min-[1200px]:[align-content:start] min-[1200px]:[align-items:start] min-[1200px]:gap-4`,
          useIndependentColumns && 'min-[1200px]:h-full',
        )}
      >
        <SportsSidebarMenu
          entries={sportsMenuEntries}
          vertical={vertical}
          mode={context.mode}
          activeTagSlug={context.activeTagSlug}
          countByTagSlug={sportsCountsBySlug}
          documentScroll={context.isEventRoute}
          independentScroll={useIndependentColumns}
        />
        <div
          id="sports-layout-center-column"
          className={cn(
            'min-w-0 flex-1',
            useIndependentColumns && 'min-[1200px]:flex min-[1200px]:h-full min-[1200px]:min-h-0 min-[1200px]:flex-col',
          )}
        >
          {showShellHeader && (
            <div id="sports-layout-center-header" className="flow-root">
              {showTitle && (
                <div
                  className={cn(
                    'mb-3 flex items-center justify-between gap-3 min-[1200px]:mt-2 min-[1200px]:ml-4',
                    centerColumnHeaderClass,
                  )}
                >
                  <h1 className="text-3xl font-semibold tracking-tight text-foreground">{context.title}</h1>
                  <div
                    id="sports-title-row-actions"
                    className="ml-auto flex min-h-11 min-w-22 items-center justify-end gap-2 min-[1200px]:mr-2"
                  />
                </div>
              )}
              {showSportSectionPills && context.sportSlug && (
                <div className={cn('mb-3 flex items-center gap-3 min-[1200px]:ml-4', centerColumnHeaderClass)}>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => router.push(`${verticalConfig.basePath}/${context.sportSlug}/games` as Route)}
                      className={cn(
                        'rounded-full bg-card px-6 py-2.5 text-sm font-semibold text-foreground transition-colors',
                        activeSection === 'games' && 'bg-primary text-primary-foreground',
                      )}
                    >
                      Games
                    </button>
                    <button
                      type="button"
                      onClick={() => router.push(`${verticalConfig.basePath}/${context.sportSlug}/props` as Route)}
                      className={cn(
                        'rounded-full bg-card px-6 py-2.5 text-sm font-semibold text-foreground transition-colors',
                        activeSection === 'props' && 'bg-primary text-primary-foreground',
                      )}
                    >
                      Props
                    </button>
                  </div>
                  <div
                    id="sports-section-row-actions"
                    className="ml-auto flex min-w-0 items-center justify-end min-[1200px]:mr-2 min-[1200px]:w-[372px]"
                  />
                </div>
              )}
            </div>
          )}
          <div
            id="sports-layout-center-body"
            className={cn(
              useIndependentColumns && 'min-[1200px]:min-h-0 min-[1200px]:flex-1 min-[1200px]:overflow-hidden',
            )}
          >
            {children}
          </div>
        </div>
      </div>
    </main>
  )
}
