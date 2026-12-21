import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from 'bun:test'

const STORAGE_ENV_KEYS = [
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'S3_BUCKET',
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_PUBLIC_URL',
  'S3_FORCE_PATH_STYLE',
  'AWS_REGION',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
] as const

const ENV_SNAPSHOT = STORAGE_ENV_KEYS.reduce<Record<string, string | undefined>>((acc, key) => {
  acc[key] = process.env[key]
  return acc
}, {})

function clearStorageEnv() {
  STORAGE_ENV_KEYS.forEach((key) => {
    delete process.env[key]
  })
}

async function loadStorageModule() {
  return await import('@/lib/storage')
}

async function loadStorageUploadModule() {
  return await import('@/lib/storage-upload')
}

describe('storage compatibility', () => {
  beforeEach(() => {
    clearStorageEnv()
    jest.restoreAllMocks()
  })

  afterEach(() => {
    STORAGE_ENV_KEYS.forEach((key) => {
      const snapshotValue = ENV_SNAPSHOT[key]
      if (snapshotValue === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = snapshotValue
      }
    })
    jest.restoreAllMocks()
  })

  it('uses Supabase public URL when Supabase env vars are configured', async () => {
    process.env.SUPABASE_URL = 'https://demo.supabase.co'
    process.env.SUPABASE_SECRET_KEY = 'secret-key'

    const { getPublicAssetUrl, resolveStorageRuntimeConfig } = await loadStorageModule()
    expect(getPublicAssetUrl('theme/logo.png')).toBe(
      'https://demo.supabase.co/storage/v1/object/public/kuest-assets/theme/logo.png',
    )
    expect(getPublicAssetUrl('https://cdn.example.com/direct.png')).toBe('https://cdn.example.com/direct.png')
    expect(resolveStorageRuntimeConfig().supabaseSecretKey).toBe('secret-key')
  })

  it('falls back to the legacy service role key', async () => {
    process.env.SUPABASE_URL = 'https://demo.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'legacy-service-role-key'

    const { resolveStorageRuntimeConfig } = await loadStorageModule()
    expect(resolveStorageRuntimeConfig().supabaseSecretKey).toBe('legacy-service-role-key')
  })

  it('prefers the secret key when both Supabase keys are configured', async () => {
    process.env.SUPABASE_URL = 'https://demo.supabase.co'
    process.env.SUPABASE_SECRET_KEY = 'secret-key'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'legacy-service-role-key'

    const { resolveStorageRuntimeConfig } = await loadStorageModule()
    expect(resolveStorageRuntimeConfig().supabaseSecretKey).toBe('secret-key')
  })

  it('uses S3 public URL when Supabase is not configured', async () => {
    process.env.S3_BUCKET = 'kuest-assets'
    process.env.S3_ENDPOINT = 'https://s3.example.com/'
    process.env.S3_ACCESS_KEY_ID = 's3-key'
    process.env.S3_SECRET_ACCESS_KEY = 's3-secret'

    const { getPublicAssetUrl } = await loadStorageModule()
    expect(getPublicAssetUrl('users/avatar.jpg')).toBe('https://s3.example.com/kuest-assets/users/avatar.jpg')
  })

  it('prefers S3_PUBLIC_URL as public base when provided', async () => {
    process.env.S3_BUCKET = 'kuest-assets'
    process.env.S3_ENDPOINT = 'https://s3.example.com'
    process.env.S3_ACCESS_KEY_ID = 's3-key'
    process.env.S3_SECRET_ACCESS_KEY = 's3-secret'
    process.env.S3_PUBLIC_URL = 'https://cdn.example.com/assets/'

    const { getPublicAssetUrl } = await loadStorageModule()
    expect(getPublicAssetUrl('users/avatar.jpg')).toBe('https://cdn.example.com/assets/users/avatar.jpg')
  })

  it('throws on partial Supabase configuration', async () => {
    process.env.SUPABASE_URL = 'https://demo.supabase.co'

    const { getPublicAssetUrl } = await loadStorageModule()
    expect(() => getPublicAssetUrl('users/avatar.jpg')).toThrow(
      'SUPABASE_URL and SUPABASE_SECRET_KEY must be set together.',
    )
  })

  it('returns empty string for relative assets when no provider is configured', async () => {
    const { getPublicAssetUrl } = await loadStorageModule()
    expect(getPublicAssetUrl('users/avatar.jpg')).toBe('')
    expect(getPublicAssetUrl(null)).toBe('')
  })

  it('uses conditional write when S3 upload is called with upsert=false', async () => {
    process.env.S3_BUCKET = 'kuest-assets'
    process.env.S3_ENDPOINT = 'https://s3.example.com/'
    process.env.S3_ACCESS_KEY_ID = 's3-key'
    process.env.S3_SECRET_ACCESS_KEY = 's3-secret'

    const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }))
    const { uploadPublicAsset } = await loadStorageUploadModule()
    const { error } = await uploadPublicAsset('users/avatar.jpg', 'binary-body', {
      contentType: 'image/jpeg',
      cacheControl: '31536000',
      upsert: false,
    })

    expect(error).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, request] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/kuest-assets/users/avatar.jpg')
    expect(request.method).toBe('PUT')
    expect(request.headers).toEqual({
      'Content-Type': 'image/jpeg',
      'Cache-Control': '31536000',
      'If-None-Match': '*',
    })
    expect(request.body).toBe('binary-body')
  })

  it('uses a virtual-hosted S3 endpoint when path-style addressing is disabled', async () => {
    process.env.S3_BUCKET = 'kuest-assets'
    process.env.S3_ENDPOINT = 'https://s3.example.com'
    process.env.S3_FORCE_PATH_STYLE = 'false'
    process.env.S3_ACCESS_KEY_ID = 's3-key'
    process.env.S3_SECRET_ACCESS_KEY = 's3-secret'

    const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }))
    const { uploadPublicAsset } = await loadStorageUploadModule()
    const { error } = await uploadPublicAsset('users/avatar.jpg', 'binary-body', {
      contentType: 'image/jpeg',
      upsert: true,
      timeoutMs: 1000,
    })

    expect(error).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, request] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('https://kuest-assets.s3.example.com/users/avatar.jpg')
    expect(request.headers).toEqual({ 'Content-Type': 'image/jpeg' })
    expect(request.signal).toBeInstanceOf(AbortSignal)
  })
})
