import { describe, expect, it, spyOn } from 'bun:test'

import { logDatabaseQueryError } from '@/lib/db/utils/query-error'

describe('database query diagnostics', () => {
  it('logs nested codes once without exposing SQL, parameters or exception text', () => {
    const spy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const error = new Error('private SQL and values', {
        cause: Object.assign(new Error('secret token'), { code: 'ERR_POSTGRES_SERVER_ERROR', errno: '22P02' }),
      })
      logDatabaseQueryError(error, 'getEventRouteBySlug', 12.4)
      logDatabaseQueryError(error, 'getEventRouteBySlug', 13)
      expect(spy).toHaveBeenCalledTimes(1)
      expect(spy).toHaveBeenCalledWith('Database operation failed', {
        operation: 'getEventRouteBySlug',
        durationMs: 12,
        code: 'ERR_POSTGRES_SERVER_ERROR',
        sqlstate: '22P02',
        category: 'query',
      })
    } finally {
      spy.mockRestore()
    }
  })
})
