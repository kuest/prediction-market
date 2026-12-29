function parsePoolMax(value: string | null | undefined) {
  const parsed = value && /^\d+$/.test(value) ? Number(value) : undefined
  return parsed && Number.isSafeInteger(parsed) && parsed <= 1000 ? parsed : undefined
}

export function resolveDatabasePoolOptions(env: NodeJS.ProcessEnv, url: string) {
  const rawMax = env.POSTGRES_POOL_MAX?.trim()
  const explicitMax = parsePoolMax(rawMax)
  if (rawMax && explicitMax === undefined) {
    console.warn('POSTGRES_POOL_MAX must be an integer between 1 and 1000; using the configured default.')
  }
  const urlMax = URL.canParse(url) ? new URL(url).searchParams.get('max') : null
  const validUrlMax = parsePoolMax(urlMax)
  if (urlMax !== null && validUrlMax === undefined) {
    console.warn('Invalid PostgreSQL URL pool maximum; using the runtime default.')
  }
  const fallbackMax = env.VERCEL_ENV ? 3 : urlMax !== null ? 10 : undefined
  const max = explicitMax ?? (validUrlMax === undefined ? fallbackMax : undefined)

  return {
    ...(max !== undefined && { max }),
    prepare: false,
    connectionTimeout: 10,
    idleTimeout: env.VERCEL_ENV ? 10 : 20,
  }
}
