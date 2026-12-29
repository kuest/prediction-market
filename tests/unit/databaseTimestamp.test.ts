import { describe, expect, it } from 'bun:test'

import { accounts, sessions, users, verifications, wallets } from '@/lib/db/schema/auth/tables'
import { settings } from '@/lib/db/schema/settings/tables'
import { toOptionalIsoString, toRequiredIsoString } from '@/lib/db/utils/timestamp'

describe('database timestamp normalization', () => {
  it('matches the existing timezone-aware auth and settings columns for relational JSON decoding', () => {
    for (const column of [
      users.created_at,
      users.updated_at,
      users.deposit_wallet_signed_at,
      sessions.created_at,
      sessions.updated_at,
      sessions.expires_at,
      accounts.access_token_expires_at,
      accounts.refresh_token_expires_at,
      accounts.created_at,
      accounts.updated_at,
      verifications.expires_at,
      verifications.created_at,
      verifications.updated_at,
      wallets.created_at,
      settings.created_at,
      settings.updated_at,
    ]) {
      expect(column.getSQLType()).toBe('timestamp with time zone')
    }
  })

  it.each([new Date('2026-12-29T15:00:00Z'), '2026-12-29 12:00:00-03:00', '2026-12-29T15:00:00Z'])(
    'normalizes %s without changing the instant',
    (value) => {
      expect(toRequiredIsoString(value)).toBe('2026-12-29T15:00:00.000Z')
    },
  )

  it.each([undefined, null, '', 'invalid', new Date(NaN), 0])('rejects invalid timestamp %s', (value) => {
    expect(toOptionalIsoString(value)).toBeNull()
    expect(() => toRequiredIsoString(value)).toThrow('Invalid database timestamp')
  })
})
