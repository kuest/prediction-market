import { afterEach, describe, expect, it, mock } from 'bun:test'

import { fetchCommunityProfileByUsername } from '@/lib/community-profile'

import { stubGlobal, unstubAllGlobals } from '../bun-test-helpers'

function readProfile(response: Response) {
  const fetchMock = mock(async () => response)
  stubGlobal('fetch', fetchMock)
  return fetchCommunityProfileByUsername({ communityApiUrl: 'https://community.example.com', username: 'example' })
}

afterEach(unstubAllGlobals)

describe('community profile responses', () => {
  it.each([204, 404])('returns null for confirmed absence (%i)', async (status) => {
    expect(await readProfile(new Response(null, { status }))).toBeNull()
  })
  it.each([
    '',
    '  ',
    '<html>Bad gateway</html>',
    '[]',
    '{"username":42}',
    '{}',
    '{"unrelated":true}',
    '{"username":"  "}',
    '{"avatar_url":"https://example.com/avatar.png"}',
  ])('treats invalid successful responses as unavailable: %s', async (body) => {
    await expect(readProfile(new Response(body))).rejects.toThrow('community profile response')
  })
  it('preserves a valid profile', async () => {
    const profile = { username: 'example', deposit_wallet_address: '0xabc', avatar_url: null }
    expect(await readProfile(Response.json(profile))).toEqual(profile)
  })
  it('does not treat an upstream outage as a missing profile', async () => {
    await expect(readProfile(new Response(null, { status: 503 }))).rejects.toThrow('Failed to load community profile')
  })
})
