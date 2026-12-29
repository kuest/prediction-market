'use client'

import { useQuery } from '@tanstack/react-query'
import { useLocale } from 'next-intl'

import type { PlatformNavigationTag } from '@/lib/platform-navigation'

import { usePlatformNavigationData } from '@/app/[locale]/(platform)/_providers/PlatformNavigationProvider'

export function usePlatformSearchNavigation() {
  const locale = useLocale()
  const { tags } = usePlatformNavigationData()
  const { data } = useQuery({
    queryKey: ['platform-search-navigation', locale],
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/platform/navigation?locale=${encodeURIComponent(locale)}`, { signal })
      if (!response.ok) {
        throw new Error('Navigation unavailable')
      }
      return (await response.json()) as PlatformNavigationTag[]
    },
  })

  return data ?? tags
}
