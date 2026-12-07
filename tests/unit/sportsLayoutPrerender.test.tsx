import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

let pathname = '/sports/baseball/games'
let pendingPath = false

void mock.module('@/i18n/navigation', () => ({
  usePathname: () => {
    if (pendingPath) {
      throw new Promise(() => {})
    }
    return pathname
  },
  useRouter: () => ({ push() {} }),
}))

void mock.module('@/app/[locale]/(platform)/sports/_components/SportsSidebarMenu', () => ({
  default: ({ activeTagSlug }: { activeTagSlug: string | null }) => (
    <nav aria-label="Sports" data-active={activeTagSlug ?? ''} />
  ),
}))

const layoutProps = {
  sportsMenuEntries: [],
  canonicalSlugByAliasKey: { baseball: 'baseball' },
  h1TitleBySlug: { baseball: 'Baseball' },
  sectionsBySlug: { baseball: { gamesEnabled: true, propsEnabled: true } },
}

afterEach(() => {
  pendingPath = false
  pathname = '/sports/baseball/games'
  cleanup()
})

describe('sports layout prerendering', () => {
  it('can render the page content while the pathname is not available', async () => {
    const { default: SportsLayoutShell } =
      await import('@/app/[locale]/(platform)/sports/_components/SportsLayoutShell')
    pendingPath = true

    const html = renderToStaticMarkup(<SportsLayoutShell {...layoutProps}>Cached games</SportsLayoutShell>)

    expect(html).toContain('Cached games')
    expect(html).toContain('aria-label="Sports"')
  })

  it('updates route-dependent navigation without replacing the page content', async () => {
    const { default: SportsLayoutShell } =
      await import('@/app/[locale]/(platform)/sports/_components/SportsLayoutShell')
    const page = <div data-testid="games">Cached games</div>
    const { getByRole, getByTestId, rerender } = render(<SportsLayoutShell {...layoutProps}>{page}</SportsLayoutShell>)

    const games = getByTestId('games')
    expect(getByRole('navigation').getAttribute('data-active')).toBe('baseball')
    pathname = '/sports/soon'
    rerender(<SportsLayoutShell {...layoutProps}>{page}</SportsLayoutShell>)
    expect(getByRole('navigation').getAttribute('data-active')).toBe('')
    expect(getByTestId('games')).toBe(games)
  })
})
