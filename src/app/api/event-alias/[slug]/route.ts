import { cacheTags } from '@/lib/cache-tags'
import { EventRepository } from '@/lib/db/queries/event'
import { isEventAliasCandidate } from '@/lib/event-alias-redirect'
import { isRedundantSettledUpDownMarket } from '@/lib/events-routing'

export async function GET(request: Request, { params }: RouteContext<'/api/event-alias/[slug]'>) {
  const { slug } = await params
  if (!isEventAliasCandidate(slug) || new URL(request.url).search) {
    return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }

  const { data } = await EventRepository.getEventRouteBySlug(slug, 'alias')
  const shouldRedirect = Boolean(data && isRedundantSettledUpDownMarket(data, slug))
  const maxAge = shouldRedirect ? 86_400 : 30

  return new Response(shouldRedirect ? '1' : '0', {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': `public, max-age=0, s-maxage=${maxAge}, must-revalidate`,
      'Vercel-CDN-Cache-Control': `public, max-age=${maxAge}`,
      'Vercel-Cache-Tag': cacheTags.event(slug),
      ...(process.env.VERCEL_DEPLOYMENT_ID ? { 'X-Event-Alias-Deployment': process.env.VERCEL_DEPLOYMENT_ID } : {}),
    },
  })
}
