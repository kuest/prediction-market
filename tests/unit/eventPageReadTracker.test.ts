import { describe, expect, it, spyOn } from 'bun:test'

import { createEventPageReadTracker } from '@/lib/event-page-read-tracker'

describe('event page read diagnostics', () => {
  it('names pending reads after a failure without changing parallel execution', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const theme = Promise.withResolvers<string>()
    try {
      const track = createEventPageReadTracker()
      const pending = track('runtime-theme', () => theme.promise)
      const failure = new Error('private details')
      await expect(
        track('event-route', async () => {
          throw failure
        }),
      ).rejects.toThrow(failure)
      expect(warn).toHaveBeenCalledWith('Event page read failed', {
        stage: 'event-route',
        durationMs: expect.any(Number),
        pending: 'runtime-theme',
      })
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private details')
      theme.resolve('theme')
      expect(await pending).toBe('theme')
    } finally {
      theme.resolve('theme')
      warn.mockRestore()
    }
  })
})
