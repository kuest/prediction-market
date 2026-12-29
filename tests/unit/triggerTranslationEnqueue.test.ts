import { afterEach, beforeEach, expect, it, mock } from 'bun:test'

void mock.module('@/i18n/locale-settings', () => ({
  loadAutomaticTranslationsEnabled: async () => true,
  loadRulesTranslationsEnabled: async () => false,
  loadEnabledLocales: async () => ['en', 'de'],
}))
void mock.module('@/lib/site-url', () => ({ default: () => 'https://example.test' }))

const { triggerTranslationEnqueue } = await import('@/lib/translations/trigger-enqueue')
const originalFetch = globalThis.fetch
const originalSecret = process.env.CRON_SECRET
const requested: URL[] = []
beforeEach(() => {
  requested.length = 0
  process.env.CRON_SECRET = 'fixture'
  globalThis.fetch = mock(async (url: URL | RequestInfo) => {
    requested.push(new URL(String(url)))
    return new Response(null, { status: 200 })
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalSecret === undefined) {
    delete process.env.CRON_SECRET
  } else {
    process.env.CRON_SECRET = originalSecret
  }
})

it('enqueues every unique target in batches of at most 100', async () => {
  const ids = Array.from({ length: 245 }, (_, index) => String(index).padStart(26, '0'))
  await triggerTranslationEnqueue([...ids, ids[0]])
  const batches = requested.map((url) => url.searchParams.get('event_ids')!.split(','))
  expect(batches.map((batch) => batch.length)).toEqual([100, 100, 45])
  expect(batches.flat()).toEqual(ids)
})

it('does not request enqueue after the sync deadline', async () => {
  await triggerTranslationEnqueue(['0'.repeat(26)], Date.now() - 1)
  expect(requested).toHaveLength(0)
})

it('keeps the untargeted discovery trigger', async () => {
  await triggerTranslationEnqueue()
  expect(requested).toHaveLength(1)
  expect(requested[0].searchParams.has('event_ids')).toBe(false)
})
