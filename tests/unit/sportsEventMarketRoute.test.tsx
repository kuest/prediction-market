import { beforeEach, describe, expect, it, mock } from 'bun:test'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  route: mock(),
  shell: mock(),
  grouped: mock(),
  notFound: mock(),
  redirect: mock(),
}))

const baseEvent = { slug: 'match-event', sports_sport_slug: 'soccer', markets: [{ slug: 'display-market' }] }
const auxiliaryEvent = { slug: 'match-event-props', markets: [{ slug: 'auxiliary-market' }] }
const route = {
  slug: 'match-event',
  sports_sport_slug: 'soccer',
  sports_event_slug: 'match',
  sports_section: 'games',
  market_exists: true,
}
const card = { event: baseEvent, detailMarkets: baseEvent.markets }

void mock.module('next/navigation', () => ({ notFound: mocks.notFound }))
void mock.module('@/i18n/navigation', () => ({ redirect: mocks.redirect }))
void mock.module('@/i18n/root-locale', () => ({ getRootLocale: async () => 'en' }))
void mock.module('@/lib/event-page-data', () => ({
  getEventRouteBySlug: mocks.route,
  resolveCanonicalEventSlugFromSportsPath: async () => 'match-event',
  loadEventPageShellData: mocks.shell,
}))
void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: {
    getSportsEventGroupBySlug: mocks.grouped,
    listEvents: async () => ({ data: [], error: null }),
  },
}))
void mock.module('@/lib/db/queries/sports-menu', () => ({
  SportsMenuRepository: {
    resolveCanonicalSlugByAlias: async () => ({ data: 'soccer' }),
    getLayoutData: async () => ({ data: { h1TitleBySlug: {} } }),
  },
}))
void mock.module('@/app/[locale]/(platform)/sports/_utils/sports-games-data', () => ({
  buildSportsGamesCardGroups: () => [{ primaryCard: card, marketViewCards: [{ card }] }],
  mergeSportsGamesCardMarkets: () => baseEvent.markets,
  buildSportsGamesCards: () => [],
}))
void mock.module('@/app/[locale]/(platform)/event/[slug]/_components/EventMarketChannelProvider', () => ({
  default: () => null,
}))
void mock.module('@/app/[locale]/(platform)/sports/_components/SportsEventCenter', () => ({ default: () => null }))
void mock.module('@/components/seo/EventStructuredData', () => ({ default: () => null }))
void mock.module('@/lib/ai/market-context-config', () => ({
  loadMarketContextSettings: async () => ({ enabled: false }),
}))
void mock.module('@/lib/event-faq-server', () => ({ buildTranslatedEventFaqItems: async () => [] }))
void mock.module('@/lib/theme-settings', () => ({ loadRuntimeThemeState: async () => ({ site: { name: 'Kuest' } }) }))
void mock.module('@/lib/static-params', () => ({
  STATIC_PARAMS_PLACEHOLDER: '__placeholder__',
  shouldBypassPublicShellPlaceholder: () => false,
}))

const { renderSportsVerticalEventMarketPage } =
  await import('@/app/[locale]/(platform)/sports/_utils/sports-event-page')
const { buildEventPageMetadata } = await import('@/lib/event-open-graph')

describe('sports market route validation', () => {
  beforeEach(() => {
    mocks.notFound.mockReset().mockImplementation(() => {
      throw new Error('not-found')
    })
    mocks.redirect.mockReset().mockImplementation(() => {
      throw new Error('redirect')
    })
    mocks.route.mockReset().mockResolvedValue(route)
    mocks.grouped.mockReset().mockResolvedValue({ data: [baseEvent, auxiliaryEvent], error: null })
    mocks.shell.mockReset().mockResolvedValue({ title: 'Match title', site: { name: 'Kuest' }, route })
  })

  it.each(['display-market', 'auxiliary-market'])('accepts all original grouped event markets: %s', async (market) => {
    await expect(
      renderSportsVerticalEventMarketPage({ sport: 'soccer', event: 'match', market, vertical: 'sports' }),
    ).resolves.toBeTruthy()
    expect(mocks.notFound).not.toHaveBeenCalled()
  })

  it('rejects a slug absent from the original grouped event markets', async () => {
    await expect(
      renderSportsVerticalEventMarketPage({ sport: 'soccer', event: 'match', market: 'invalid', vertical: 'sports' }),
    ).rejects.toThrow('not-found')
  })

  it('uses the validated grouped market canonical URL for metadata', async () => {
    const metadata = await buildEventPageMetadata({
      eventSlug: route.slug,
      locale: 'en',
      marketSlug: 'auxiliary-market',
    })
    expect(metadata.alternates?.canonical?.toString()).toEndWith('/sports/soccer/match/auxiliary-market')
    expect(mocks.shell).toHaveBeenCalledWith(route.slug, 'en', 'auxiliary-market')
  })

  it('rejects invalid and unvalidated sport market URLs before producing metadata', async () => {
    for (const market_exists of [false, undefined]) {
      mocks.shell.mockResolvedValueOnce({
        title: 'Match title',
        site: { name: 'Kuest' },
        route: { ...route, market_exists },
      })
      await expect(
        buildEventPageMetadata({ eventSlug: route.slug, locale: 'en', marketSlug: 'invalid' }),
      ).rejects.toThrow('not-found')
    }
  })

  it('keeps metadata for a redundant settled Up/Down alias pointing to the event canonical', async () => {
    const slug = 'btc-updown-15m-1793623500'
    mocks.shell.mockResolvedValueOnce({
      title: 'Bitcoin',
      site: { name: 'Kuest' },
      route: {
        slug,
        market_exists: false,
        status: 'resolved',
        total_markets_count: 1,
        series_slug: 'btc-up-or-down-15m',
      },
    })
    const metadata = await buildEventPageMetadata({ eventSlug: slug, locale: 'en', marketSlug: slug })
    expect(metadata.alternates?.canonical?.toString()).toEndWith('/event/' + slug)
  })
})
