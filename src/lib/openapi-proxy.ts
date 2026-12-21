import { PLAYGROUND_REQUEST_HEADER } from '@/lib/openapi-playground-request'
import { isJsonContentType } from '@/lib/openapi-playground-result'
import { OPENAPI_SERVER_URLS } from '@/lib/openapi-servers'
import resolveSiteUrl from '@/lib/site-url'

function toUrlOrigin(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

function resolveCreatorHostname(siteUrl: string | undefined): string | null {
  const raw = siteUrl?.trim()
  if (!raw) {
    return null
  }

  try {
    const hostname = new URL(raw).hostname.trim()
    return hostname || null
  } catch {
    return null
  }
}

function resolveCreatorHostnameFromEnv(): string | null {
  if (!process.env.SITE_URL?.trim() && !process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()) {
    return null
  }

  return resolveCreatorHostname(resolveSiteUrl(process.env))
}

const allowedOrigins = new Set(
  Object.values(OPENAPI_SERVER_URLS)
    .filter((url): url is string => Boolean(url))
    .map(toUrlOrigin)
    .filter((origin): origin is string => Boolean(origin)),
)

function toProxyError(message: string, status: number): Response {
  return Response.json(message, { status })
}

async function proxy(request: Request): Promise<Response> {
  const proxyRequestUrl = new URL(request.url)
  const url = proxyRequestUrl.searchParams.get('url')

  if (!url) {
    return toProxyError('[Proxy] A `url` query parameter is required for proxy url', 400)
  }

  let parsedUrl: URL

  try {
    parsedUrl = new URL(url)
  } catch {
    return toProxyError('[Proxy] Invalid `url` parameter value.', 400)
  }

  if (!allowedOrigins.has(parsedUrl.origin)) {
    return toProxyError(`[Proxy] The origin "${parsedUrl.origin}" is not allowed.`, 400)
  }

  const gammaOrigin = toUrlOrigin(OPENAPI_SERVER_URLS.gamma ?? '')
  if (gammaOrigin && parsedUrl.origin === gammaOrigin) {
    const creatorHostname = resolveCreatorHostnameFromEnv()
    if (!creatorHostname) {
      return toProxyError(
        '[Proxy] SITE_URL or VERCEL_PROJECT_PRODUCTION_URL environment variable is not configured.',
        500,
      )
    }

    // Force the creator scope for docs playground requests (immutable).
    parsedUrl.searchParams.set('creator', creatorHostname)
  }

  const requestHeaders = new Headers(request.headers)
  requestHeaders.delete(PLAYGROUND_REQUEST_HEADER)
  requestHeaders.delete('content-length')
  requestHeaders.delete('cookie')
  requestHeaders.delete('cookie2')
  requestHeaders.delete('host')
  requestHeaders.delete('origin')
  requestHeaders.set('accept-encoding', 'identity')

  const requestedMethod = request.method === 'POST' ? proxyRequestUrl.searchParams.get('method') : null
  if (requestedMethod !== null && request.headers.get(PLAYGROUND_REQUEST_HEADER) !== '1') {
    return toProxyError('[Proxy] Missing playground request header.', 403)
  }
  const method = (requestedMethod ?? request.method).toUpperCase()
  if (!['DELETE', 'GET', 'HEAD', 'PATCH', 'POST', 'PUT'].includes(method)) {
    return toProxyError('[Proxy] Unsupported request method.', 400)
  }
  const canHaveBody = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)

  try {
    const upstreamResponse = await fetch(parsedUrl.toString(), {
      method,
      cache: 'no-cache',
      headers: requestHeaders,
      body: canHaveBody ? await request.arrayBuffer() : undefined,
      redirect: 'manual',
    })
    if ([301, 302, 303, 307, 308].includes(upstreamResponse.status)) {
      await upstreamResponse.body?.cancel()
      return toProxyError('[Proxy] Upstream redirects are not allowed.', 502)
    }

    const responseHeaders = new Headers(upstreamResponse.headers)

    responseHeaders.delete('content-encoding')
    responseHeaders.delete('content-length')
    responseHeaders.delete('refresh')
    responseHeaders.delete('set-cookie')
    responseHeaders.delete('transfer-encoding')
    const contentType = responseHeaders.get('content-type')
    if (contentType || upstreamResponse.status !== 304) {
      responseHeaders.set(
        'Content-Type',
        isJsonContentType(contentType) ? 'application/json' : 'text/plain; charset=utf-8',
      )
    }
    responseHeaders.set('X-Content-Type-Options', 'nosniff')
    responseHeaders.set('Content-Security-Policy', "default-src 'none'; sandbox")
    responseHeaders.set('X-Forwarded-Host', upstreamResponse.url)
    responseHeaders.forEach((_value, key) => {
      if (key.toLowerCase().startsWith('access-control-')) {
        responseHeaders.delete(key)
      }
    })

    const body = method === 'HEAD' || upstreamResponse.body === null ? null : await upstreamResponse.arrayBuffer()

    return new Response(body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers: responseHeaders,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return toProxyError(`[Proxy] Failed to proxy request: ${message}`, 500)
  }
}

export async function DELETE(request: Request): Promise<Response> {
  return proxy(request)
}

export async function GET(request: Request): Promise<Response> {
  return proxy(request)
}

export async function HEAD(request: Request): Promise<Response> {
  return proxy(request)
}

export async function PATCH(request: Request): Promise<Response> {
  return proxy(request)
}

export async function POST(request: Request): Promise<Response> {
  return proxy(request)
}

export async function PUT(request: Request): Promise<Response> {
  return proxy(request)
}
