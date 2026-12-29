import { unstable_rethrow } from 'next/navigation'

import type { QueryResult } from '@/types'

import { DEFAULT_ERROR_MESSAGE } from '@/lib/constants'

import { logDatabaseQueryError } from './query-error'

export async function runQuery<T>(
  queryFn: () => Promise<QueryResult<T>>,
  operation = 'database query',
): Promise<QueryResult<T>> {
  const startedAt = performance.now()
  try {
    return await queryFn()
  } catch (error) {
    unstable_rethrow(error)
    logDatabaseQueryError(error, operation, performance.now() - startedAt)
    return {
      data: null,
      error: DEFAULT_ERROR_MESSAGE,
    }
  }
}
