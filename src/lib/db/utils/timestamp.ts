export function toOptionalIsoString(value: unknown): string | null {
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

export function toRequiredIsoString(value: unknown): string {
  const iso = toOptionalIsoString(value)
  if (!iso) {
    throw new Error('Invalid database timestamp')
  }
  return iso
}
