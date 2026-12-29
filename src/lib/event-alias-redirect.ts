import resolveSiteUrl from '@/lib/site-url'

export function isEventAliasCandidate(slug: string) {
  return slug.length <= 160 && /^[a-z0-9-]+$/.test(slug) && /(?:^|-)up(?:down|-or-down|-down)(?:-|$)/.test(slug)
}

export async function resolveSettledEventAlias(pathname: string, env = process.env) {
  const match = /^\/event\/([^/]+)\/\1$/.exec(pathname)
  const slug = match?.[1]
  if (!slug || !isEventAliasCandidate(slug)) {
    return null
  }

  try {
    const deploymentId = env.VERCEL_DEPLOYMENT_ID
    const isVercel = Boolean(env.VERCEL_ENV || env.VERCEL)
    const useProductionOrigin =
      env.VERCEL_ENV === 'production' && deploymentId && (env.SITE_URL || env.VERCEL_PROJECT_PRODUCTION_URL)
    const siteUrl = isVercel
      ? useProductionOrigin
        ? resolveSiteUrl(env)
        : env.VERCEL_URL && `https://${env.VERCEL_URL}`
      : `http://127.0.0.1:${env.PORT || '3000'}`
    if (!siteUrl) {
      return null
    }

    const response = await fetch(new URL(`/api/event-alias/${slug}`, siteUrl), {
      headers: deploymentId ? { 'x-deployment-id': deploymentId } : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(2_000),
    })
    if (
      response.status === 200 &&
      (!deploymentId || response.headers.get('X-Event-Alias-Deployment') === deploymentId) &&
      (await response.text()) === '1'
    ) {
      return `/event/${slug}`
    }
  } catch {
    return null
  }

  return null
}
