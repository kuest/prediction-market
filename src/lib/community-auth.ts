import { buildCommunityApiUrl } from '@/lib/community-url'
import { defaultPublicRuntimeConfig } from '@/lib/public-runtime-config.shared'

const STORAGE_KEY = 'community_auth'
const STORAGE_VERSION = 3
export const COMMUNITY_AUTH_CHANGED_EVENT = 'community-auth-changed'

export function subscribeToCommunityAuth(onChange: () => void) {
  if (typeof window === 'undefined') {
    return () => {}
  }

  window.addEventListener(COMMUNITY_AUTH_CHANGED_EVENT, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(COMMUNITY_AUTH_CHANGED_EVENT, onChange)
    window.removeEventListener('storage', onChange)
  }
}

interface StoredCommunityAuth {
  version?: number
  token: string
  address: string
  expires_at: string
  deposit_wallet_address?: string | null
}

type SignMessageFn = (args: { message: string }) => Promise<string>

interface AuthNonceResponse {
  nonce: string
  message: string
  expires_at: string
}

interface AuthVerifyResponse {
  token: string
  expires_at: string
  profile?: {
    deposit_wallet_address?: string | null
  }
}

function normalizeDepositWalletAddress(value?: string | null) {
  if (!value) {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  return trimmed.toLowerCase()
}

function isExpired(expiresAt: string) {
  const timestamp = Date.parse(expiresAt)
  if (Number.isNaN(timestamp)) {
    return true
  }
  return timestamp <= Date.now()
}

export async function parseCommunityError(response: Response, fallback: string) {
  try {
    const body = await response.json()
    if (body && typeof body.error === 'string' && body.error.trim().length > 0) {
      return body.error
    }
  } catch {
    return fallback
  }
  return fallback
}

export function loadCommunityAuth(address?: string) {
  if (typeof window === 'undefined') {
    return null
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as StoredCommunityAuth
    if (!parsed?.token || !parsed?.address || !parsed?.expires_at) {
      return null
    }
    if (parsed.version !== STORAGE_VERSION) {
      window.localStorage.removeItem(STORAGE_KEY)
      return null
    }
    if (address && parsed.address.toLowerCase() !== address.toLowerCase()) {
      return null
    }
    if (isExpired(parsed.expires_at)) {
      window.localStorage.removeItem(STORAGE_KEY)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function getCommunityAuthToken(address?: string) {
  return loadCommunityAuth(address)?.token ?? null
}

function storeCommunityAuth(auth: StoredCommunityAuth) {
  if (typeof window === 'undefined') {
    return
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(auth))
  window.dispatchEvent(new Event(COMMUNITY_AUTH_CHANGED_EVENT))
}

export function clearCommunityAuth() {
  if (typeof window === 'undefined') {
    return
  }
  window.localStorage.removeItem(STORAGE_KEY)
  window.dispatchEvent(new Event(COMMUNITY_AUTH_CHANGED_EVENT))
}

export async function ensureCommunityToken({
  address,
  signMessageAsync,
  communityApiUrl = defaultPublicRuntimeConfig.communityUrl,
  depositWalletAddress,
  forceRefresh = false,
}: {
  address: string
  signMessageAsync: SignMessageFn
  communityApiUrl?: string
  depositWalletAddress?: string | null
  forceRefresh?: boolean
}) {
  const normalizedDepositWallet = normalizeDepositWalletAddress(depositWalletAddress)
  const existing = forceRefresh ? null : loadCommunityAuth(address)
  if (existing?.token) {
    const storedDepositWallet = normalizeDepositWalletAddress(existing.deposit_wallet_address)
    if (!normalizedDepositWallet || storedDepositWallet === normalizedDepositWallet) {
      return existing.token
    }
  }

  const nonceResponse = await fetch(buildCommunityApiUrl(communityApiUrl, '/auth/nonce'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ address }),
  })

  if (!nonceResponse.ok) {
    throw new Error(await parseCommunityError(nonceResponse, 'Failed to request profile verification nonce'))
  }

  const noncePayload = (await nonceResponse.json()) as AuthNonceResponse
  const signature = await signMessageAsync({ message: noncePayload.message })

  const verifyResponse = await fetch(buildCommunityApiUrl(communityApiUrl, '/auth/verify'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      address,
      signature,
      deposit_wallet_address: normalizedDepositWallet ?? undefined,
    }),
  })

  if (!verifyResponse.ok) {
    throw new Error(await parseCommunityError(verifyResponse, 'Failed to verify profile signature'))
  }

  const verifyPayload = (await verifyResponse.json()) as AuthVerifyResponse
  const profileDepositWallet =
    verifyPayload.profile && 'deposit_wallet_address' in verifyPayload.profile
      ? normalizeDepositWalletAddress(verifyPayload.profile.deposit_wallet_address)
      : undefined
  const verifiedDepositWallet = profileDepositWallet ?? normalizedDepositWallet

  storeCommunityAuth({
    version: STORAGE_VERSION,
    token: verifyPayload.token,
    address,
    expires_at: verifyPayload.expires_at,
    deposit_wallet_address: verifiedDepositWallet,
  })

  return verifyPayload.token
}
