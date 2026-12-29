import { beforeEach, describe, expect, it, mock } from 'bun:test'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  loadPlatformMainTags: mock(),
  getExtracted: mock(),
  connection: mock(),
}))

void mock.module('next/server', () => ({
  connection: mocks.connection,
  NextResponse: { json: (data: unknown, init?: ResponseInit) => Response.json(data, init) },
}))
void mock.module('next-intl/server', () => ({ getExtracted: mocks.getExtracted }))
void mock.module('@/lib/platform-main-tags', () => ({ loadPlatformMainTags: mocks.loadPlatformMainTags }))

const { GET } = await import('@/app/api/platform/navigation/route')

describe('platform navigation route', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset())
    mocks.getExtracted.mockResolvedValue((message: string) => message)
    mocks.loadPlatformMainTags.mockResolvedValue({ data: [], globalChilds: [], error: null })
  })

  it.each(['PT', ' pt '])('accepts normalized supported locale %j', async (locale) => {
    expect(
      (await GET(new Request(`https://example.com/api/platform/navigation?locale=${encodeURIComponent(locale)}`)))
        .status,
    ).toBe(200)
    expect(mocks.loadPlatformMainTags).toHaveBeenCalledWith('pt')
  })

  it('rejects unknown nonempty locales without querying navigation', async () => {
    expect((await GET(new Request('https://example.com/api/platform/navigation?locale=xx'))).status).toBe(400)
    expect(mocks.loadPlatformMainTags).not.toHaveBeenCalled()
  })
})
