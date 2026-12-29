import { beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'

import { AuthenticationUnavailableError } from '@/lib/auth-unavailable-error'
import { TRADING_AUTH_REQUIRED_ERROR } from '@/lib/trading-auth/errors'

import { hoisted } from '../bun-test-helpers'

const mocks = hoisted(() => ({
  buildClobHmacSignature: mock(() => 'sig'),
  getUserTradingAuthSecrets: mock(),
  getCurrentUser: mock(),
}))

void mock.module('@/lib/hmac', () => ({
  buildClobHmacSignature: mocks.buildClobHmacSignature,
}))

void mock.module('@/lib/trading-auth/server', () => ({
  getUserTradingAuthSecrets: mocks.getUserTradingAuthSecrets,
}))

void mock.module('@/lib/db/queries/user', () => ({
  UserRepository: { getCurrentUser: (...args: any[]) => mocks.getCurrentUser(...args) },
}))

describe('cancelOrderAction', () => {
  beforeEach(() => {
    mocks.buildClobHmacSignature.mockReset()
    mocks.getUserTradingAuthSecrets.mockReset()
    mocks.getCurrentUser.mockReset()
  })

  it('rejects unauthenticated users', async () => {
    process.env.CLOB_URL = 'https://clob.local'
    mocks.getCurrentUser.mockResolvedValueOnce(null)

    const { cancelOrderAction } = await import('@/app/[locale]/(platform)/event/[slug]/_actions/cancel-order')
    expect(await cancelOrderAction('order-1')).toEqual({ error: 'Unauthenticated.' })
  })

  it('does not misreport a temporarily unavailable authentication service as logged out', async () => {
    mocks.getCurrentUser.mockRejectedValueOnce(new AuthenticationUnavailableError())
    const { cancelOrderAction } = await import('@/app/[locale]/(platform)/event/[slug]/_actions/cancel-order')
    expect(await cancelOrderAction('order-1')).toEqual({
      error: 'Unable to cancel this order right now. Please try again.',
    })
    expect(mocks.getUserTradingAuthSecrets).not.toHaveBeenCalled()
  })

  it('sanitizes credential storage errors without sending a cancellation', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce({ id: 'user-1' })
    mocks.getUserTradingAuthSecrets.mockRejectedValueOnce(
      Object.assign(new Error('private SQL token'), { code: 'ECONNRESET' }),
    )
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { cancelOrderAction } = await import('@/app/[locale]/(platform)/event/[slug]/_actions/cancel-order')
      expect(await cancelOrderAction('order-1')).toEqual({
        error: 'Unable to cancel this order right now. Please try again.',
      })
      expect(log).toHaveBeenCalledWith(
        'Database operation failed',
        expect.objectContaining({ operation: 'cancelOrderAction', code: 'ECONNRESET', category: 'connection' }),
      )
      expect(JSON.stringify(log.mock.calls)).not.toContain('private SQL token')
    } finally {
      log.mockRestore()
    }
  })

  it('requires trading auth and Deposit Wallet', async () => {
    process.env.CLOB_URL = 'https://clob.local'
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user-1',
      address: '0x0000000000000000000000000000000000000001',
      deposit_wallet_address: null,
    })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({ clob: null })

    const { cancelOrderAction } = await import('@/app/[locale]/(platform)/event/[slug]/_actions/cancel-order')
    expect(await cancelOrderAction('order-1')).toEqual({ error: TRADING_AUTH_REQUIRED_ERROR })

    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({ clob: { key: 'k', passphrase: 'p', secret: 's' } })
    expect(await cancelOrderAction('order-1')).toEqual({ error: 'Set up your Deposit Wallet before trading.' })
  })

  it('maps CLOB HTTP errors to user-facing messages', async () => {
    process.env.CLOB_URL = 'https://clob.local'
    mocks.getCurrentUser.mockResolvedValueOnce({
      id: 'user-1',
      address: '0x0000000000000000000000000000000000000001',
      deposit_wallet_address: '0x0000000000000000000000000000000000000002',
    })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({ clob: { key: 'k', passphrase: 'p', secret: 's' } })

    globalThis.fetch = mock().mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({ error: 'not found' }),
    }) as any

    const { cancelOrderAction } = await import('@/app/[locale]/(platform)/event/[slug]/_actions/cancel-order')
    expect(await cancelOrderAction('order-1')).toEqual({ error: 'Order not found.' })
  })

  it('cancels remotely then marks the local order cancelled', async () => {
    process.env.CLOB_URL = 'https://clob.local'
    mocks.getCurrentUser.mockResolvedValueOnce({
      id: 'user-1',
      address: '0x0000000000000000000000000000000000000001',
      deposit_wallet_address: '0x0000000000000000000000000000000000000002',
    })
    mocks.getUserTradingAuthSecrets.mockResolvedValueOnce({ clob: { key: 'k', passphrase: 'p', secret: 's' } })

    globalThis.fetch = mock().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    }) as any

    const { cancelOrderAction } = await import('@/app/[locale]/(platform)/event/[slug]/_actions/cancel-order')
    expect(await cancelOrderAction('order-1')).toEqual({ error: null })
  })
})
