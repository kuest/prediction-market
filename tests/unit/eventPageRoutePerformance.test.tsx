import type { ReactElement } from 'react'

import { beforeEach, describe, expect, it, mock } from 'bun:test'
import * as actualNextCache from 'next/cache'
import * as actualNextNavigation from 'next/navigation'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  getEventRouteBySlug: mock(),
  loadEventPagePublicContentData: mock(),
  loadRuntimeThemeState: mock(),
  redirect: mock(),
  permanentRedirect: mock(),
  notFound: mock(),
  buildTranslatedEventFaqItems: mock(),
}))

void mock.module('next/cache', () => ({
  ...actualNextCache,
  cacheLife: () => {},
  cacheTag: () => {},
}))
void mock.module('next/navigation', () => ({
  ...actualNextNavigation,
  notFound: (...args: unknown[]) => mocks.notFound(...args),
}))
void mock.module('@/i18n/navigation', () => ({
  redirect: (...args: unknown[]) => mocks.redirect(...args),
  permanentRedirect: (...args: unknown[]) => mocks.permanentRedirect(...args),
}))
void mock.module('@/i18n/root-locale', () => ({ getRootLocale: async () => 'pt' }))
void mock.module('@/lib/event-page-data', () => ({
  getEventRouteBySlug: (...args: unknown[]) => mocks.getEventRouteBySlug(...args),
  loadEventPagePublicContentData: (...args: unknown[]) => mocks.loadEventPagePublicContentData(...args),
}))
void mock.module('@/lib/theme-settings', () => ({
  loadRuntimeThemeState: (...args: unknown[]) => mocks.loadRuntimeThemeState(...args),
}))
void mock.module('@/lib/event-faq-server', () => ({
  buildTranslatedEventFaqItems: (...args: unknown[]) => mocks.buildTranslatedEventFaqItems(...args),
}))
void mock.module('@/lib/event-open-graph', () => ({ buildEventPageMetadata: async () => ({}) }))
void mock.module('@/lib/static-params', () => ({
  STATIC_PARAMS_PLACEHOLDER: '__public_shell__',
  getPublicShellStaticParams: () => [],
  shouldBypassPublicShellPlaceholder: () => false,
}))
void mock.module('@/app/[locale]/(platform)/event/[slug]/_components/EventContent', () => ({ default: () => null }))
void mock.module('@/components/seo/EventStructuredData', () => ({ default: () => null }))

const [{ default: EventPage }, { default: EventMarketPage }] = await Promise.all([
  import('@/app/[locale]/(platform)/event/[slug]/page'),
  import('@/app/[locale]/(platform)/event/[slug]/[market]/page'),
])

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks() {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve()
  }
}

const variants = [
  { name: 'event page', market: undefined, canonicalPath: '/sports/soccer/team-a-team-b' },
  { name: 'market page', market: 'winner', canonicalPath: '/sports/soccer/team-a-team-b/winner' },
] as const

async function startRendering(market: string | undefined, slug = 'legacy-match') {
  const params = Promise.resolve({ locale: 'pt', slug, market: market ?? 'winner' })
  const shell = market ? await EventMarketPage({ params } as any) : await EventPage({ params } as any)
  if (!shell || typeof shell.type !== 'function') {
    throw new Error('Expected the cached event server component')
  }
  const element = shell as ReactElement<Record<string, unknown>>
  return {
    rendering: (shell.type as (props: typeof element.props) => Promise<unknown>)(element.props),
  }
}

describe('cold event route loading', () => {
  beforeEach(() => {
    mocks.getEventRouteBySlug.mockReset()
    mocks.loadEventPagePublicContentData.mockReset()
    mocks.loadRuntimeThemeState.mockReset()
    mocks.buildTranslatedEventFaqItems.mockReset().mockResolvedValue([])
    mocks.redirect.mockReset().mockImplementation(() => {
      throw new Error('canonical-redirect')
    })
    mocks.permanentRedirect.mockReset().mockImplementation(() => {
      throw new Error('permanent-redirect')
    })
    mocks.notFound.mockReset().mockImplementation(() => {
      throw new Error('not-found')
    })
  })

  it.each(['previous-round', 'btc-updown-15m-1764540000'])(
    'redirects any settled Up/Down alias after proxy fallback: %s',
    async (slug) => {
      mocks.getEventRouteBySlug.mockResolvedValue({
        slug,
        series_slug: 'btc-up-or-down-15m',
        status: 'resolved',
        total_markets_count: 1,
      })
      mocks.loadEventPagePublicContentData.mockResolvedValue({ event: { slug, status: 'resolved' } })
      mocks.loadRuntimeThemeState.mockResolvedValue({ site: { name: 'Kuest' } })

      const { rendering } = await startRendering(slug, slug)

      await expect(rendering).rejects.toThrow('permanent-redirect')
      expect(mocks.permanentRedirect).toHaveBeenCalledWith({ href: '/event/' + slug, locale: 'pt' })
      expect(mocks.loadEventPagePublicContentData).not.toHaveBeenCalled()
      expect(mocks.loadRuntimeThemeState).not.toHaveBeenCalled()
      expect(mocks.buildTranslatedEventFaqItems).not.toHaveBeenCalled()
    },
  )

  it.each([
    { status: 'archived', total_markets_count: 1, series_slug: 'btc-up-or-down-15m' },
    { status: 'active', total_markets_count: 1, series_slug: 'btc-up-or-down-15m' },
    { status: 'resolved', total_markets_count: 2, series_slug: 'btc-up-or-down-15m' },
    { status: 'resolved', total_markets_count: 1, series_slug: 'other-series' },
  ])('renders market pages when the proxy does not confirm a redirect: %j', async (details) => {
    const slug = 'btc-updown-15m-1764540000'
    const event = { slug, ...details, markets: [{ slug }] }
    mocks.getEventRouteBySlug.mockResolvedValue(event)
    mocks.loadEventPagePublicContentData.mockResolvedValue({ event })
    mocks.loadRuntimeThemeState.mockResolvedValue({ site: { name: 'Kuest' } })

    const { rendering } = await startRendering(slug, slug)
    await rendering
    expect(mocks.permanentRedirect).not.toHaveBeenCalled()
    expect(mocks.loadEventPagePublicContentData).toHaveBeenCalledWith(slug, 'pt')
  })

  it.each(variants)('redirects a cold $name before content or theme finish', async ({ market, canonicalPath }) => {
    const content = deferred<unknown>()
    const theme = deferred<unknown>()
    mocks.loadEventPagePublicContentData.mockReturnValue(content.promise)
    mocks.loadRuntimeThemeState.mockReturnValue(theme.promise)
    mocks.getEventRouteBySlug.mockResolvedValue({
      slug: 'legacy-match',
      sports_sport_slug: 'soccer',
      sports_event_slug: 'team-a-team-b',
      sports_section: 'games',
    })

    const { rendering } = await startRendering(market)
    let rejection: unknown
    void rendering.catch((error) => {
      rejection = error
    })
    await flushMicrotasks()

    expect(rejection).toEqual(new Error('canonical-redirect'))
    expect(mocks.redirect).toHaveBeenCalledWith({ href: canonicalPath, locale: 'pt' })
    expect(mocks.buildTranslatedEventFaqItems).not.toHaveBeenCalled()

    if (market) {
      expect(mocks.loadEventPagePublicContentData).not.toHaveBeenCalled()
      expect(mocks.loadRuntimeThemeState).not.toHaveBeenCalled()
    } else {
      // The redirect's Promise.all must also handle later failures from work already started.
      content.reject(new Error('late-content-failure'))
      theme.reject(new Error('late-theme-failure'))
      await flushMicrotasks()
    }
  })

  it.each(variants)(
    'validates market routes before hydration but keeps event pages parallel: $name',
    async ({ market }) => {
      const route = deferred<unknown>()
      mocks.getEventRouteBySlug.mockReturnValue(route.promise)
      mocks.loadEventPagePublicContentData.mockResolvedValue({
        event: { slug: 'legacy-match', series_slug: null, is_bookmarked: false, markets: [{ slug: 'winner' }] },
        marketContextEnabled: false,
        seriesEvents: [],
        liveChartConfig: null,
      })
      mocks.loadRuntimeThemeState.mockResolvedValue({ site: { name: 'Kuest' } })

      const { rendering } = await startRendering(market)
      await flushMicrotasks()

      expect(mocks.loadEventPagePublicContentData).toHaveBeenCalledTimes(market ? 0 : 1)
      expect(mocks.loadRuntimeThemeState).toHaveBeenCalledTimes(market ? 0 : 1)
      expect(mocks.buildTranslatedEventFaqItems).not.toHaveBeenCalled()

      route.resolve({ slug: 'legacy-match' })
      await rendering
      expect(mocks.loadEventPagePublicContentData).toHaveBeenCalledWith('legacy-match', 'pt')
      expect(mocks.loadRuntimeThemeState).toHaveBeenCalledTimes(1)
      expect(mocks.buildTranslatedEventFaqItems).toHaveBeenCalledTimes(1)
      expect(mocks.redirect).not.toHaveBeenCalled()
    },
  )

  it('rejects an invalid non-sports market slug before heavy event hydration', async () => {
    mocks.getEventRouteBySlug.mockResolvedValue({ slug: 'legacy-match', market_exists: false })
    const { rendering } = await startRendering('fake-market')
    await expect(rendering).rejects.toThrow('not-found')
    expect(mocks.getEventRouteBySlug).toHaveBeenCalledWith('legacy-match', 'fake-market')
    expect(mocks.loadEventPagePublicContentData).not.toHaveBeenCalled()
    expect(mocks.loadRuntimeThemeState).not.toHaveBeenCalled()
  })

  it('keeps the fallback for grouped sports markets and validates the hydrated slug', async () => {
    mocks.getEventRouteBySlug.mockResolvedValue({ slug: 'legacy-match', market_exists: null, sports_section: 'props' })
    mocks.loadRuntimeThemeState.mockResolvedValue({ site: { name: 'Kuest' } })
    mocks.loadEventPagePublicContentData.mockResolvedValue({
      event: { slug: 'legacy-match', markets: [{ slug: 'winner' }] },
    })
    await (
      await startRendering('winner')
    ).rendering
    await expect((await startRendering('fake-market')).rendering).rejects.toThrow('not-found')
    mocks.loadEventPagePublicContentData.mockResolvedValue({
      event: { slug: 'legacy-match', markets: [] },
      isDegraded: true,
    })
    await expect((await startRendering('fake-market')).rendering).rejects.toThrow('Failed to validate event market')
  })

  it.each(variants)('returns not-found for $name before cold content finishes', async ({ market }) => {
    mocks.getEventRouteBySlug.mockResolvedValue(null)
    mocks.loadEventPagePublicContentData.mockReturnValue(new Promise(() => {}))
    mocks.loadRuntimeThemeState.mockReturnValue(new Promise(() => {}))

    const { rendering } = await startRendering(market)
    let rejection: unknown
    void rendering.catch((error) => {
      rejection = error
    })
    await flushMicrotasks()

    expect(rejection).toEqual(new Error('not-found'))
    expect(mocks.redirect).not.toHaveBeenCalled()
  })
})
