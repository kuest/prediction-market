import {
  loadAutomaticTranslationsEnabled,
  loadEnabledLocales,
  loadRulesTranslationsEnabled,
} from '@/i18n/locale-settings'
import resolveSiteUrl from '@/lib/site-url'
import { isNonDefaultLocale } from '@/lib/translations/jobs'

export async function triggerTranslationEnqueue(
  eventIds: string[] = [],
  deadlineMs = Date.now() + 25_000,
): Promise<void> {
  const cronSecret = process.env.CRON_SECRET?.trim()
  if (!cronSecret) {
    return
  }

  try {
    const [automaticTranslationsEnabled, rulesTranslationsEnabled, enabledLocales] = await Promise.all([
      loadAutomaticTranslationsEnabled(),
      loadRulesTranslationsEnabled(),
      loadEnabledLocales(),
    ])
    if ((!automaticTranslationsEnabled && !rulesTranslationsEnabled) || !enabledLocales.some(isNonDefaultLocale)) {
      return
    }

    const baseUrl = resolveSiteUrl({
      ...process.env,
      VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_URL?.trim() || process.env.VERCEL_PROJECT_PRODUCTION_URL,
    })
    const ids = [...new Set(eventIds)]
    for (let offset = 0; offset < Math.max(1, ids.length); offset += 100) {
      const timeoutMs = Math.min(25_000, deadlineMs - Date.now())
      if (timeoutMs <= 0) {
        break
      }
      const url = new URL('/api/sync/translations/enqueue', baseUrl)
      if (ids.length > 0) {
        url.searchParams.set('event_ids', ids.slice(offset, offset + 100).join(','))
      }
      try {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${cronSecret}` },
          cache: 'no-store',
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!response.ok) {
          console.error(`Translation enqueue trigger failed (${response.status}).`)
        }
      } catch (error) {
        console.error('Translation enqueue trigger failed:', error)
      }
    }
  } catch (error) {
    console.error('Translation enqueue trigger failed:', error)
  }
}
