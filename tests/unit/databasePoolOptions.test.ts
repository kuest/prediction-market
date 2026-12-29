import { describe, expect, it, spyOn } from 'bun:test'

import { resolveDatabasePoolOptions } from '@/lib/db/pool-options'

const url = 'postgres://localhost/db'

describe('database pool options', () => {
  it('bounds Vercel pool size without changing standalone defaults', () => {
    expect(resolveDatabasePoolOptions({ VERCEL_ENV: 'production' }, url)).toEqual({
      max: 3,
      prepare: false,
      connectionTimeout: 10,
      idleTimeout: 10,
    })
    expect(resolveDatabasePoolOptions({}, url)).toEqual({
      prepare: false,
      connectionTimeout: 10,
      idleTimeout: 10,
    })
  })

  it('respects URL max and validates an explicit operator override', () => {
    expect(resolveDatabasePoolOptions({ VERCEL_ENV: 'production' }, `${url}?max=5`)).not.toHaveProperty('max')
    expect(resolveDatabasePoolOptions({ VERCEL_ENV: 'production', POSTGRES_POOL_MAX: '8' }, url).max).toBe(8)
    for (const value of ['0', '-1', '1.5', 'abc', 'Infinity', '1001']) {
      expect(resolveDatabasePoolOptions({ VERCEL_ENV: 'production', POSTGRES_POOL_MAX: value }, url).max).toBe(3)
    }
  })

  it('keeps Vercel bounded for invalid URL values and warns without leaking the values', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const value of ['', 'abc', '0', '-1', '3.5', '1001']) {
        expect(resolveDatabasePoolOptions({ VERCEL_ENV: 'production' }, `${url}?max=${value}`).max).toBe(3)
      }
      expect(resolveDatabasePoolOptions({ POSTGRES_POOL_MAX: 'invalid' }, url)).not.toHaveProperty('max')
      expect(warn).toHaveBeenCalledTimes(7)
      expect(warn.mock.calls.flat().join(' ')).not.toContain('abc')
    } finally {
      warn.mockRestore()
    }
  })
})
