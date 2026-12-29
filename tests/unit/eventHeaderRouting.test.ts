import { describe, expect, it } from 'bun:test'

import type { Event } from '@/types'

import { resolveEventHeaderSubcategoryHref } from '@/lib/event-header-routing'
import { resolveEventHeaderTaxonomy } from '@/lib/event-header-taxonomy'

describe('event header routing', () => {
  it('routes unstructured Sports children to prediction results', () => {
    expect(
      resolveEventHeaderSubcategoryHref({
        event: {},
        mainSlug: 'sports',
        subcategorySlug: 'HCL',
      }),
    ).toBe('/predictions/hcl')
  })

  it('keeps structured Sports children on sports routes', () => {
    expect(
      resolveEventHeaderSubcategoryHref({
        event: {
          sports_event_slug: 'lakers-celtics-2026-03-09',
          sports_sport_slug: 'nba',
        },
        mainSlug: 'sports',
        subcategorySlug: 'NBA',
      }),
    ).toBe('/sports/nba')
  })

  it('keeps non-dedicated category children on their category routes', () => {
    expect(
      resolveEventHeaderSubcategoryHref({
        event: {},
        mainSlug: 'politics',
        subcategorySlug: 'Brazil',
      }),
    ).toBe('/politics/brazil')
  })
})

describe('event header taxonomy', () => {
  const event = {
    tags: [
      { slug: 'politics', name: 'Politics', isMainCategory: true },
      { slug: 'bitcoin', name: 'Bitcoin', isMainCategory: false },
      { slug: 'brazil', name: 'Brazil', isMainCategory: false },
    ],
  } as Event
  const tags = [{ slug: 'politics', name: 'Politics', childs: [] }]

  it('does not use a fallback belonging to a different category', () => {
    expect(resolveEventHeaderTaxonomy({ event, tags, childParentMap: { bitcoin: 'crypto' } })?.subcategory).toBeNull()
  })

  it('uses only a fallback associated with the resolved main category', () => {
    expect(
      resolveEventHeaderTaxonomy({ event, tags, childParentMap: { bitcoin: 'crypto', brazil: 'politics' } })
        ?.subcategory,
    ).toEqual({
      href: null,
      label: 'Brazil',
    })
  })
})
