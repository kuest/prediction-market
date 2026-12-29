import { drizzleAdapter } from '@better-auth/drizzle-adapter/relations-v2'
import { getChainIdFromMessage } from '@reown/appkit-siwe'
import { betterAuth } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { deleteSessionCookie } from 'better-auth/cookies'
import { generateRandomString } from 'better-auth/crypto'
import { nextCookies } from 'better-auth/next-js'
import { customSession, siwe, twoFactor } from 'better-auth/plugins'
import { createPublicClient, http } from 'viem'

import { isAdminWallet } from '@/lib/admin'
import { AffiliateRepository } from '@/lib/db/queries/affiliate'
import { db } from '@/lib/drizzle'
import { resolvePublicRuntimeEnv } from '@/lib/public-runtime-config.shared'
import resolveSiteUrl from '@/lib/site-url'
import { getPublicAssetUrl } from '@/lib/storage'
import { DEFAULT_THEME_SITE_NAME } from '@/lib/theme-site-identity'
import { ensureUserTradingAuthSecretFingerprint } from '@/lib/trading-auth/server'
import { sanitizeTradingAuthSettings } from '@/lib/trading-auth/utils'
import { isWalletPlaceholderEmail } from '@/lib/user-email'

import * as schema from './db/schema'

const TWO_FACTOR_COOKIE_NAME = 'two_factor'
const TWO_FACTOR_PENDING_MAX_AGE = 3 * 60
const AFFILIATE_COOKIE_NAME = 'platform_affiliate'
const AFFILIATE_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const SITE_URL = resolveSiteUrl(process.env)
const siteUrlObject = new URL(SITE_URL)
const SIWE_DOMAIN = siteUrlObject.host
const SIWE_EMAIL_DOMAIN = siteUrlObject.hostname || 'kuest.com'
const BUILD_ONLY_BETTER_AUTH_SECRET = 'runtime-env-only-build-placeholder-secret-32-chars-minimum'

function resolveBetterAuthSecret() {
  if (process.env.BETTER_AUTH_SECRET?.trim()) {
    return process.env.BETTER_AUTH_SECRET
  }

  if (!process.env.POSTGRES_URL?.trim()) {
    return BUILD_ONLY_BETTER_AUTH_SECRET
  }

  return undefined
}

function parseTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null
  }
  if (value instanceof Date) {
    return value.getTime()
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== 'string') {
    return null
  }
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

function parseAffiliateCookie(rawValue: string | null) {
  if (!rawValue) {
    return null
  }
  try {
    const parsed = JSON.parse(rawValue) as Record<string, unknown>
    return {
      affiliateCode: typeof parsed.affiliateCode === 'string' ? parsed.affiliateCode : undefined,
      timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : undefined,
    }
  } catch {
    return null
  }
}

function siweTwoFactorRedirect() {
  return {
    id: 'siwe-two-factor-redirect',
    hooks: {
      after: [
        {
          matcher(context: any) {
            return context.path === '/siwe/verify'
          },
          handler: createAuthMiddleware(async (ctx) => {
            const data = ctx.context.newSession

            if (!data?.user?.twoFactorEnabled) {
              return
            }

            const sessionToken = await ctx.getSignedCookie(
              ctx.context.authCookies.sessionToken.name,
              ctx.context.secret,
            )
            if (sessionToken) {
              const existingSession = await ctx.context.internalAdapter.findSession(sessionToken)
              if (existingSession?.session?.userId === data.user.id) {
                return
              }
            }

            deleteSessionCookie(ctx, true)
            await ctx.context.internalAdapter.deleteSession(data.session.token)

            const twoFactorCookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE_NAME, {
              maxAge: TWO_FACTOR_PENDING_MAX_AGE,
            })
            const identifier = `2fa-${generateRandomString(20)}`

            await ctx.context.internalAdapter.createVerificationValue({
              value: data.user.id,
              identifier,
              expiresAt: new Date(Date.now() + TWO_FACTOR_PENDING_MAX_AGE * 1000),
            })

            await ctx.setSignedCookie(twoFactorCookie.name, identifier, ctx.context.secret, twoFactorCookie.attributes)

            return ctx.json({ twoFactorRedirect: true })
          }),
        },
      ],
    },
  }
}

export const auth = betterAuth({
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema,
  }),
  appName: DEFAULT_THEME_SITE_NAME,
  secret: resolveBetterAuthSecret(),
  baseURL: SITE_URL,
  logger: {
    log(level, message, ...args) {
      if (message === 'Cookie cache payload failed schema validation') {
        const issues = (args[0] as { issues?: Array<{ code: string; path: Array<string | number> }> })?.issues ?? []
        console.warn(
          '[Better Auth]: Cookie cache payload failed schema validation',
          JSON.stringify(issues.map(({ code, path }) => ({ code, path }))),
        )
        return
      }
      console[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log'](`[Better Auth]: ${message}`, ...args)
    },
  },
  disabledPaths: ['/update-user'],
  advanced: {
    database: {
      generateId: false,
      joins: true,
    },
  },
  databaseHooks: {
    user: {
      create: {
        async after(user, ctx) {
          if (!ctx) {
            return
          }

          const referral = parseAffiliateCookie(ctx.getCookie(AFFILIATE_COOKIE_NAME))
          if (!referral?.affiliateCode) {
            return
          }

          const referralTimestamp = parseTimestampMs(referral.timestamp)
          if (referralTimestamp === null) {
            return
          }

          const now = Date.now()
          if (referralTimestamp > now || now - referralTimestamp > AFFILIATE_COOKIE_MAX_AGE_MS) {
            return
          }

          try {
            const { data: affiliate } = await AffiliateRepository.getAffiliateByCode(referral.affiliateCode)
            const affiliateUserId = affiliate?.id ?? null

            if (!affiliateUserId || affiliateUserId === user.id) {
              return
            }

            await AffiliateRepository.recordReferral({
              user_id: user.id,
              affiliate_user_id: affiliateUserId,
            })
            ctx.setCookie(AFFILIATE_COOKIE_NAME, '', { path: '/', maxAge: 0 })
          } catch (error) {
            ctx.context.logger.error('Failed to record affiliate referral', error)
          }
        },
      },
    },
  },
  plugins: [
    customSession(async ({ user, session }) => {
      const userId = String((user as any).id ?? '')
      const email = isWalletPlaceholderEmail(user.email, [SIWE_EMAIL_DOMAIN]) ? '' : user.email
      const rawSettings = (user as any).settings as Record<string, any> | undefined
      const hydratedSettings =
        rawSettings && userId ? await ensureUserTradingAuthSecretFingerprint(userId, rawSettings) : rawSettings
      const settings = hydratedSettings ? sanitizeTradingAuthSettings(hydratedSettings) : hydratedSettings

      return {
        user: {
          ...user,
          email,
          settings,
          image: user.image ? getPublicAssetUrl(user.image) : '',
          is_admin: isAdminWallet(user.name),
        },
        session,
      }
    }),
    siwe({
      schema: {
        walletAddress: {
          modelName: 'wallets',
          fields: {
            userId: 'user_id',
            address: 'address',
            chainId: 'chain_id',
            isPrimary: 'is_primary',
            createdAt: 'created_at',
          },
        },
      },
      domain: SIWE_DOMAIN,
      emailDomainName: SIWE_EMAIL_DOMAIN,
      anonymous: true,
      // ERC-4361 only permits alphanumeric characters in a SIWE nonce.
      // Better Auth's default alphabet also includes `-` and `_`, which
      // makes Reown reject the message before it reaches the wallet.
      getNonce: async () => generateRandomString(32, 'a-z', 'A-Z', '0-9'),
      verifyMessage: async ({ message, signature, address }) => {
        const chainId = getChainIdFromMessage(message)
        const { reownAppKitProjectId } = resolvePublicRuntimeEnv(process.env)

        const publicClient = createPublicClient({
          transport: http(`https://rpc.walletconnect.org/v1/?chainId=${chainId}&projectId=${reownAppKitProjectId}`),
        })

        return await publicClient.verifyMessage({
          message,
          address: address as `0x${string}`,
          signature: signature as `0x${string}`,
        })
      },
    }),
    siweTwoFactorRedirect(),
    twoFactor({
      allowPasswordless: true,
      skipVerificationOnEnable: false,
      schema: {
        user: {
          fields: {
            twoFactorEnabled: 'two_factor_enabled',
          },
        },
        twoFactor: {
          modelName: 'two_factors',
          fields: {
            secret: 'secret',
            backupCodes: 'backup_codes',
            userId: 'user_id',
            failedVerificationCount: 'failed_verification_count',
            lockedUntil: 'locked_until',
          },
        },
      },
    }),
    nextCookies(),
  ],
  user: {
    modelName: 'users',
    fields: {
      name: 'address',
      email: 'email',
      emailVerified: 'email_verified',
      image: 'image',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
    additionalFields: {
      address: {
        type: 'string',
        input: false,
      },
      username: {
        type: 'string',
        input: false,
      },
      settings: {
        type: 'json',
        input: false,
      },
      deposit_wallet_address: {
        type: 'string',
        input: false,
      },
      deposit_wallet_signature: {
        type: 'string',
        input: false,
      },
      deposit_wallet_status: {
        type: 'string',
        input: false,
      },
      deposit_wallet_signed_at: {
        type: 'date',
        input: false,
      },
      deposit_wallet_tx_hash: {
        type: 'string',
        input: false,
      },
      affiliate_code: {
        type: 'string',
        input: false,
      },
      referred_by_user_id: {
        type: 'string',
        input: false,
      },
    },
    changeEmail: {
      enabled: true,
    },
  },
  session: {
    modelName: 'sessions',
    cookieCache: {
      enabled: true,
      maxAge: 5 * 60,
    },
    fields: {
      userId: 'user_id',
      token: 'token',
      expiresAt: 'expires_at',
      ipAddress: 'ip_address',
      userAgent: 'user_agent',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
  account: {
    modelName: 'accounts',
    fields: {
      userId: 'user_id',
      accountId: 'account_id',
      providerId: 'provider_id',
      accessToken: 'access_token',
      refreshToken: 'refresh_token',
      idToken: 'id_token',
      accessTokenExpiresAt: 'access_token_expires_at',
      refreshTokenExpiresAt: 'refresh_token_expires_at',
      scope: 'scope',
      password: 'password',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
  verification: {
    modelName: 'verifications',
    fields: {
      identifier: 'identifier',
      value: 'value',
      expiresAt: 'expires_at',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
})
