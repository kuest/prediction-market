export function resolveDatabasePoolOptions(env: NodeJS.ProcessEnv, url: string) {
  const rawMax = env.POSTGRES_POOL_MAX?.trim()
  const configuredMax = rawMax && /^\d+$/.test(rawMax) ? Number(rawMax) : undefined
  const explicitMax =
    configuredMax && Number.isSafeInteger(configuredMax) && configuredMax <= 1000 ? configuredMax : undefined
  const urlHasMax = URL.canParse(url) && new URL(url).searchParams.has('max')
  const max = explicitMax ?? (env.VERCEL_ENV && !urlHasMax ? 3 : undefined)

  return {
    ...(max !== undefined && { max }),
    prepare: false,
    connectionTimeout: 10,
    idleTimeout: env.VERCEL_ENV ? 10 : 20,
  }
}
