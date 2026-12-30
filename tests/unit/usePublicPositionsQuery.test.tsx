import type { ReactNode } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, mock } from 'bun:test'

import type { MarketStatusFilter } from '@/app/[locale]/(platform)/profile/_types/PublicPositionsTypes'

import { usePublicPositionsQuery } from '@/app/[locale]/(platform)/profile/_hooks/usePublicPositionsQuery'
import { PublicRuntimeConfigContext } from '@/hooks/usePublicRuntimeConfig'
import { defaultPublicRuntimeConfig } from '@/lib/public-runtime-config.shared'

import { stubGlobal, unstubAllGlobals } from '../bun-test-helpers'

const dataUrl = 'https://data-api.example'
const upstreamIcon = 'https://cdn.example.com/upstream.png'
const localIcon = 'https://cdn.example.com/local.png'

function conditionId(index: number) {
  return '0x' + index.toString(16).padStart(64, '0')
}

function renderPositions(status: MarketStatusFilter) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } })
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <PublicRuntimeConfigContext.Provider value={{ ...defaultPublicRuntimeConfig, dataUrl }}>
          {children}
        </PublicRuntimeConfigContext.Provider>
      </QueryClientProvider>
    )
  }

  return renderHook(
    () =>
      usePublicPositionsQuery({
        userAddress: '0xuser',
        status,
        minAmountFilter: 'All',
        sortBy: 'currentValue',
        sortDirection: 'desc',
        searchQuery: '',
      }),
    { wrapper },
  )
}

afterEach(unstubAllGlobals)

describe('public positions artwork', () => {
  it('batches a full closed page and applies local artwork, keeping the upstream icon when absent or failed', async () => {
    const ids = Array.from({ length: 500 }, (_, index) => conditionId(index + 1000))
    const batches: string[][] = []
    const fetchMock = mock((url: string, options?: RequestInit) => {
      if (url.startsWith(dataUrl + '/closed-positions?')) {
        return Promise.resolve(Response.json(ids.map((id) => ({ conditionId: id, icon: upstreamIcon }))))
      }

      expect(url).toBe('/api/markets/status')
      const conditionIds = JSON.parse(String(options?.body)).conditionIds as string[]
      batches.push(conditionIds)
      if (conditionIds[0] === ids[200]) {
        return Promise.resolve(new Response(null, { status: 500 }))
      }

      return Promise.resolve(
        Response.json({
          data: conditionIds.map((id) => ({
            condition_id: id,
            is_resolved: true,
            icon_url: id === ids[1] ? undefined : localIcon,
          })),
        }),
      )
    })
    stubGlobal('fetch', fetchMock)
    const { result, unmount } = renderPositions('closed')
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    const positions = result.current.data?.pages[0] ?? []
    expect(positions).toHaveLength(500)
    expect(positions[0].icon).toBe(localIcon)
    expect(positions[1].icon).toBe(upstreamIcon)
    expect(positions[200].icon).toBe(upstreamIcon)
    expect(positions[499].icon).toBe(localIcon)
    expect(batches.map((batch) => batch.length)).toEqual([200, 200, 100])
    expect(fetchMock).toHaveBeenCalledTimes(4)
    unmount()
  })

  it('keeps the active-resolution filter, using local and upstream artwork independently', async () => {
    const ids = [conditionId(2000), conditionId(2001), conditionId(2002)]
    const fetchMock = mock((url: string) => {
      if (url.startsWith(dataUrl + '/positions?')) {
        return Promise.resolve(Response.json(ids.map((id) => ({ conditionId: id, icon: upstreamIcon }))))
      }
      expect(url).toBe('/api/markets/status')
      return Promise.resolve(
        Response.json({
          data: [
            { condition_id: ids[0], is_resolved: false, icon_url: localIcon },
            { condition_id: ids[1], is_resolved: false },
            { condition_id: ids[2], is_resolved: true, icon_url: localIcon },
          ],
        }),
      )
    })
    stubGlobal('fetch', fetchMock)
    const { result, unmount } = renderPositions('active')
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.pages[0]?.map((position) => position.icon)).toEqual([localIcon, upstreamIcon])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    unmount()
  })
})
