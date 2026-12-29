const loggedErrors = new WeakSet<object>()

export function logDatabaseQueryError(error: unknown, operation: string, durationMs: number) {
  let cause = error
  let code: string | undefined
  let sqlstate: string | undefined
  for (let depth = 0; depth < 4 && cause && typeof cause === 'object'; depth++) {
    const entry = cause as { code?: unknown; errno?: unknown; cause?: unknown }
    if (typeof entry.code === 'string' && /^(ERR_[A-Z0-9_]{1,64}|E[A-Z0-9_]{2,30})$/.test(entry.code)) {
      code ??= entry.code
    }
    for (const value of [entry.errno, entry.code]) {
      if (typeof value === 'string' && /^[0-9A-Z]{5}$/.test(value)) {
        sqlstate ??= value
      }
    }
    cause = entry.cause
  }
  if (error && typeof error === 'object') {
    if (loggedErrors.has(error)) {
      return
    }
    loggedErrors.add(error)
  }
  const category =
    sqlstate === '57014' || /TIMEOUT|ETIMEDOUT/.test(code ?? '')
      ? 'timeout'
      : sqlstate?.startsWith('08') ||
          sqlstate === '53300' ||
          /CONNECTION|CONNECT|SOCKET|ECONNRESET|ECONNREFUSED|EPIPE|EHOSTUNREACH|ENETUNREACH/.test(code ?? '')
        ? 'connection'
        : sqlstate?.startsWith('22') || sqlstate?.startsWith('42')
          ? 'query'
          : 'database'
  console.error('Database operation failed', {
    operation,
    durationMs: Math.round(durationMs),
    code,
    sqlstate,
    category,
    bunVersion: process.versions.bun,
  })
}
