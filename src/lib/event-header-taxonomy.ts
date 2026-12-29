import type { PlatformNavigationTag } from '@/lib/platform-navigation'
import type { Event } from '@/types'

import { resolveEventHeaderSubcategoryHref } from '@/lib/event-header-routing'
import { isPlatformMainCategorySlug } from '@/lib/platform-routing'

export interface EventHeaderTaxonomyItemData {
  href: string | null
  label: string
}

export interface EventHeaderTaxonomy {
  category: EventHeaderTaxonomyItemData
  subcategory: EventHeaderTaxonomyItemData | null
}

function normalizeTagSlug(value: string | null | undefined) {
  return value?.trim().toLowerCase() ?? ''
}

export function resolveEventHeaderTaxonomy({
  event,
  childParentMap,
  tags,
}: {
  childParentMap: Record<string, string>
  event: Event
  tags: PlatformNavigationTag[]
}): EventHeaderTaxonomy | null {
  const normalizedEventTags = event.tags
    .map((tag) => ({
      isMainCategory: tag.isMainCategory,
      label: tag.name.trim(),
      slug: normalizeTagSlug(tag.slug),
    }))
    .filter((tag) => tag.slug.length > 0)

  const mainEventTag =
    normalizedEventTags.find((tag) => tag.isMainCategory && isPlatformMainCategorySlug(tag.slug)) ?? null
  const fallbackTaggedSubcategory =
    normalizedEventTags.find((tag) => !tag.isMainCategory && childParentMap[tag.slug]) ?? null
  const resolvedMainSlug =
    mainEventTag?.slug ??
    (fallbackTaggedSubcategory ? normalizeTagSlug(childParentMap[fallbackTaggedSubcategory.slug]) : '')

  const navigationMainTag = tags.find((tag) => normalizeTagSlug(tag.slug) === resolvedMainSlug) ?? null
  const categoryLabel = navigationMainTag?.name.trim() || mainEventTag?.label || event.main_tag?.trim() || null

  if (!categoryLabel) {
    return null
  }

  const nonMainEventTags = normalizedEventTags.filter((tag) => !tag.isMainCategory && tag.slug !== resolvedMainSlug)
  const nonMainEventTagSlugs = new Set(nonMainEventTags.map((tag) => tag.slug))
  const matchedSubcategory =
    navigationMainTag?.childs.find((child) => nonMainEventTagSlugs.has(normalizeTagSlug(child.slug))) ?? null
  const fallbackSubcategory = matchedSubcategory
    ? null
    : (nonMainEventTags.find(
        (tag) => Boolean(resolvedMainSlug) && normalizeTagSlug(childParentMap[tag.slug]) === resolvedMainSlug,
      ) ?? null)

  return {
    category: {
      href: navigationMainTag ? `/${resolvedMainSlug}` : null,
      label: categoryLabel,
    },
    subcategory: matchedSubcategory
      ? {
          href: resolveEventHeaderSubcategoryHref({
            event,
            mainSlug: resolvedMainSlug,
            subcategorySlug: matchedSubcategory.slug,
          }),
          label: matchedSubcategory.name.trim(),
        }
      : fallbackSubcategory
        ? {
            href: null,
            label: fallbackSubcategory.label,
          }
        : null,
  }
}
