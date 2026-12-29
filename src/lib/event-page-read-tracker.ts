import { unstable_rethrow } from 'next/navigation'

export function createEventPageReadTracker() {
  const pending = new Set<string>()
  let failureLogged = false

  return async function track<T>(stage: string, read: () => Promise<T>): Promise<T> {
    const startedAt = performance.now()
    pending.add(stage)
    try {
      const result = await read()
      const durationMs = Math.round(performance.now() - startedAt)
      if (durationMs >= 15_000) {
        console.warn('Slow event page read', { stage, durationMs })
      }
      return result
    } catch (error) {
      unstable_rethrow(error)
      if (!failureLogged) {
        failureLogged = true
        console.warn('Event page read failed', {
          stage,
          durationMs: Math.round(performance.now() - startedAt),
          pending: [...pending].filter((name) => name !== stage).join(','),
        })
      }
      throw error
    } finally {
      pending.delete(stage)
    }
  }
}
