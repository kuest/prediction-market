import type { NextConfig } from 'next'

import { withSentryConfig } from '@sentry/nextjs/config'
import { createMDX } from 'fumadocs-mdx/next'
import createNextIntlPlugin from 'next-intl/plugin'
import { PHASE_PRODUCTION_BUILD } from 'next/constants'

import { resolveCommitSha } from '@/lib/git'
import { getOptimizedImageRemotePatterns } from '@/lib/image/image-optimization'
import { resolvePublicShellPrerenderMode } from '@/lib/public-shell-env'

const optimizedImageRemotePatterns = getOptimizedImageRemotePatterns(process.env)
const commitSha = resolveCommitSha()
const instantNavigationTest = process.env.NEXT_INSTANT_TEST === '1'

const config: NextConfig = {
  output: instantNavigationTest || process.env.VERCEL_ENV ? undefined : 'standalone',
  distDir: instantNavigationTest ? '.next/instant-test' : undefined,
  deploymentId: process.env.VERCEL_ENV ? undefined : commitSha,
  cacheComponents: true,
  partialPrefetching: true,
  typedRoutes: true,
  transpilePackages: ['@sentry/nextjs'],
  reactStrictMode: false,
  reactCompiler: true,
  compress: false,
  typescript: {
    ignoreBuildErrors: !!process.env.VERCEL_ENV,
  },
  experimental: {
    turbopackFileSystemCacheForBuild: false,
    agentUpgrade: 'latest',
    exposeTestingApiInProductionBuild: instantNavigationTest,
    inlineCss: true,
    serverActions: {
      bodySizeLimit: '2mb',
    },
    typedEnv: true,
    turbopackRustReactCompiler: true,
  },
  images: {
    unoptimized: process.env.DISABLE_IMAGE_OPTIMIZATION === 'true',
    loader: 'custom',
    loaderFile: './src/lib/image/image-loader.ts',
    deviceSizes: [256, 384, 640, 768],
    imageSizes: [16, 20, 24, 32, 36, 40, 42, 44, 48, 56, 64, 96, 128],
    remotePatterns: optimizedImageRemotePatterns,
  },
  async headers() {
    return [
      {
        source: '/sw.js',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/javascript; charset=utf-8',
          },
          {
            key: 'Cache-Control',
            value: 'no-cache, no-store, must-revalidate',
          },
          {
            key: 'Content-Security-Policy',
            value: "default-src 'self'; script-src 'self'",
          },
        ],
      },
    ]
  },
  async redirects() {
    return [
      {
        source: '/sitemaps/sitemap/:id.xml',
        destination: '/sitemaps/:id.xml',
        permanent: true,
      },
      {
        source: '/docs/my-account/affiliate-program',
        destination: '/docs/my-account/rewards',
        permanent: true,
      },
      {
        source: '/docs/my-account/affiliate-program.md',
        destination: '/docs/my-account/rewards.md',
        permanent: true,
      },
      {
        source: '/:locale/docs/my-account/affiliate-program',
        destination: '/:locale/docs/my-account/rewards',
        permanent: true,
      },
      {
        source: '/:locale/docs/my-account/affiliate-program.md',
        destination: '/:locale/docs/my-account/rewards.md',
        permanent: true,
      },
    ]
  },
  async rewrites() {
    return [
      {
        source: '/docs/:path*.md',
        destination: '/llms.md/:path*',
      },
      {
        source: '/:locale/docs/:path*.md',
        destination: '/llms.md/:path*',
      },
      {
        source: '/@:username',
        destination: '/profile/:username',
      },
      {
        source: '/:locale/@:username',
        destination: '/:locale/profile/:username',
      },
    ]
  },
  env: {
    COMMIT_SHA: commitSha,
    KUEST_ARTIFACT_PRERENDER_PUBLIC_SHELL: String(
      resolvePublicShellPrerenderMode({
        ...process.env,
        NEXT_PHASE: process.env.NODE_ENV === 'production' ? 'phase-production-build' : undefined,
      }),
    ),
  },
}

const withMDX = createMDX({
  configPath: 'docs.config.ts',
})

const withNextIntl = createNextIntlPlugin({
  experimental: {
    extract: true,
    srcPath: './src',
    messages: {
      path: './src/i18n/messages',
      format: 'json',
      locales: 'infer',
      sourceLocale: 'en',
    },
  },
})

export default async function getConfig(phase: string) {
  const buildConfig: NextConfig = { ...config, env: { ...config.env } }
  if (phase === PHASE_PRODUCTION_BUILD) {
    try {
      const { collectAdminOnlyMessageIds } = await import('./scripts/admin-message-ids')
      buildConfig.env = {
        ...buildConfig.env,
        KUEST_ADMIN_ONLY_MESSAGE_IDS: JSON.stringify(await collectAdminOnlyMessageIds()),
      }
    } catch {
      buildConfig.env = { ...buildConfig.env, KUEST_ADMIN_ONLY_MESSAGE_IDS: '[]' }
      console.warn('Could not isolate admin locale messages; preserving full client catalogs.')
    }
  }

  return withSentryConfig(withNextIntl(withMDX(buildConfig)), {
    telemetry: false,
    silent: true,
  })
}
