import { sql } from 'drizzle-orm'
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

import { CLOB_ORDER_TYPE } from '@/lib/constants'

export const users = pgTable(
  'users',
  {
    id: text().primaryKey(),
    address: text().notNull(),
    email: text().notNull().unique(),
    email_verified: boolean().default(false).notNull(),
    image: text('image'),
    created_at: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp({ withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    two_factor_enabled: boolean().default(false),
    username: text(),
    settings: jsonb()
      .$type<Record<string, any>>()
      .default({
        trading: {
          market_order_type: CLOB_ORDER_TYPE.FAK,
          show_slippage_warning: false,
        },
      }),
    deposit_wallet_address: text('deposit_wallet_address'),
    deposit_wallet_signature: text('deposit_wallet_signature'),
    deposit_wallet_signed_at: timestamp('deposit_wallet_signed_at', { withTimezone: true }),
    deposit_wallet_status: text('deposit_wallet_status'),
    deposit_wallet_tx_hash: text('deposit_wallet_tx_hash'),
    affiliate_code: text(),
    referred_by_user_id: text().references((): any => users.id, { onDelete: 'set null' }),
  },
  (table) => ({
    usernameLowerUniqueIdx: uniqueIndex('idx_users_username').on(sql`LOWER(${table.username})`),
    usernameSearchIdx: index('idx_users_username_lower_gin_trgm').using(
      'gin',
      sql`LOWER(${table.username}) extensions.gin_trgm_ops`,
    ),
    referredByUserIdIdx: index('idx_users_referred_by_user_id').on(table.referred_by_user_id),
  }),
)

export const arbitrage_order_rate_limits = pgTable('arbitrage_order_rate_limits', {
  user_id: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  window_started_at: timestamp({ withTimezone: true }).defaultNow().notNull(),
  request_count: integer().default(0).notNull(),
  updated_at: timestamp({ withTimezone: true })
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
})

export const sessions = pgTable('sessions', {
  id: text().primaryKey(),
  expires_at: timestamp({ withTimezone: true }).notNull(),
  token: text().notNull().unique(),
  created_at: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp({ withTimezone: true })
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
  ip_address: text(),
  user_agent: text(),
  user_id: text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
})

export const accounts = pgTable('accounts', {
  id: text().primaryKey(),
  account_id: text().notNull(),
  provider_id: text().notNull(),
  issuer: text(),
  user_id: text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  access_token: text(),
  refresh_token: text(),
  id_token: text(),
  access_token_expires_at: timestamp({ withTimezone: true }),
  refresh_token_expires_at: timestamp({ withTimezone: true }),
  scope: text(),
  password: text(),
  created_at: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp({ withTimezone: true })
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
})

export const verifications = pgTable('verifications', {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text('value').notNull(),
  expires_at: timestamp({ withTimezone: true }).notNull(),
  created_at: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp({ withTimezone: true })
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
})

export const wallets = pgTable('wallets', {
  id: text().primaryKey(),
  user_id: text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  address: text().notNull(),
  chain_id: integer().notNull(),
  is_primary: boolean().default(false),
  created_at: timestamp({ withTimezone: true }).notNull(),
})

export const two_factors = pgTable('two_factors', {
  id: text().primaryKey(),
  secret: text().notNull(),
  backup_codes: text().notNull(),
  verified: boolean().default(true).notNull(),
  failed_verification_count: integer().default(0).notNull(),
  locked_until: timestamp({ withTimezone: true }),
  user_id: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
})
