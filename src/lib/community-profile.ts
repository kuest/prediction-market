import { buildCommunityApiUrl } from '@/lib/community-url'

export const COMMUNITY_PROFILE_LOOKUP_TIMEOUT_MS = 8_000

export interface CommunityProfile {
  id?: string
  address?: string
  username?: string
  avatar_url?: string
  deposit_wallet_address?: string
  created_at?: string
}

export interface CommunityProfileDeleteNonce {
  nonce: string
  message: string
  expires_at: string
}

export async function fetchCommunityProfileByAddress({
  communityApiUrl,
  address,
  signal,
}: {
  communityApiUrl: string
  address: string
  signal?: AbortSignal
}): Promise<CommunityProfile | null> {
  const url = buildCommunityApiUrl(communityApiUrl, '/profile')
  url.searchParams.set('address', address)
  return await fetchCommunityProfile(url, signal)
}

export async function fetchCommunityProfileByUsername({
  communityApiUrl,
  username,
  signal,
}: {
  communityApiUrl: string
  username: string
  signal?: AbortSignal
}): Promise<CommunityProfile | null> {
  const url = buildCommunityApiUrl(communityApiUrl, '/profile')
  url.searchParams.set('username', username)
  return await fetchCommunityProfile(url, signal)
}

async function fetchCommunityProfile(url: URL, signal?: AbortSignal) {
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  })

  if (response.status === 404 || response.status === 204) {
    return null
  }
  if (!response.ok) {
    throw new Error('Failed to load community profile.')
  }

  const body = await response.text()
  if (!body.trim()) {
    throw new Error('Empty community profile response.')
  }

  let profile: unknown
  try {
    profile = JSON.parse(body)
  } catch {
    throw new Error('Invalid community profile response.')
  }

  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error('Invalid community profile response.')
  }

  const fields = profile as Record<string, unknown>
  for (const field of ['id', 'address', 'username', 'avatar_url', 'deposit_wallet_address', 'created_at']) {
    if (fields[field] != null && typeof fields[field] !== 'string') {
      throw new Error('Invalid community profile response.')
    }
  }
  if (
    !['id', 'address', 'username', 'deposit_wallet_address'].some((field) => {
      const value = fields[field]
      return typeof value === 'string' && value.trim().length > 0
    })
  ) {
    throw new Error('Invalid community profile response.')
  }
  return profile as CommunityProfile
}

export async function updateCommunityProfile({
  communityApiUrl,
  token,
  username,
  image,
}: {
  communityApiUrl: string
  token: string
  username?: string
  image?: File | null
}) {
  const communityForm = new FormData()
  const trimmedUsername = username?.trim()
  if (trimmedUsername) {
    communityForm.append('username', trimmedUsername)
  }
  if (image) {
    communityForm.append('image', image)
  }

  return await fetch(buildCommunityApiUrl(communityApiUrl, '/profile'), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: communityForm,
  })
}

export async function requestCommunityProfileDeleteNonce({
  communityApiUrl,
  token,
}: {
  communityApiUrl: string
  token: string
}): Promise<CommunityProfileDeleteNonce> {
  const response = await fetch(buildCommunityApiUrl(communityApiUrl, '/profile/delete/nonce'), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
  })

  if (!response.ok) {
    throw new Error('Failed to prepare account deletion.')
  }

  return (await response.json()) as CommunityProfileDeleteNonce
}

export async function deleteCommunityProfileData({
  communityApiUrl,
  token,
  signature,
}: {
  communityApiUrl: string
  token: string
  signature: string
}) {
  return await fetch(buildCommunityApiUrl(communityApiUrl, '/profile'), {
    method: 'DELETE',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ signature }),
  })
}
