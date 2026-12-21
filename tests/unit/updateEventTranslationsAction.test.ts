import { beforeEach, describe, expect, it, jest, mock } from 'bun:test'

import type { NonDefaultLocale } from '@/i18n/locales'

import { NON_DEFAULT_LOCALES } from '@/i18n/locales'
import { cacheTags } from '@/lib/cache-tags'

import { hoisted } from '../bun-test-helpers'

function completeTranslations(overrides: Partial<Record<NonDefaultLocale, string>> = {}) {
  return NON_DEFAULT_LOCALES.reduce<Record<NonDefaultLocale, string>>(
    (translations, locale) => {
      translations[locale] = overrides[locale] ?? ''
      return translations
    },
    {} as Record<NonDefaultLocale, string>,
  )
}

const mocks = hoisted(() => ({
  getCurrentUser: mock(),
  revalidatePath: mock(),
  updateEventTranslationsById: mock(),
  updateTag: mock(),
}))

void mock.module('next/cache', () => ({
  revalidatePath: (...args: any[]) => mocks.revalidatePath(...args),
  updateTag: (...args: any[]) => mocks.updateTag(...args),
}))

void mock.module('@/lib/db/queries/event', () => ({
  EventRepository: {
    updateEventTranslationsById: (...args: any[]) => mocks.updateEventTranslationsById(...args),
  },
}))

void mock.module('@/lib/db/queries/user', () => ({
  UserRepository: {
    getCurrentUser: (...args: any[]) => mocks.getCurrentUser(...args),
  },
}))

const { updateEventTranslationsAction } = await import('@/app/[locale]/admin/events/_actions/update-event-translations')

describe('updateEventTranslationsAction', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('updates event translations and invalidates public event caches', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce({ id: 'admin-1', is_admin: true })
    mocks.updateEventTranslationsById.mockResolvedValueOnce({
      data: {
        slug: 'event-slug',
        translations: { pt: 'Título traduzido' },
      },
      error: null,
    })

    const translations = completeTranslations({
      pt: ' Título traduzido ',
      fr: '',
    })
    const result = await updateEventTranslationsAction('event-1', translations)

    expect(result).toEqual({
      success: true,
      data: { pt: 'Título traduzido' },
    })
    expect(mocks.updateEventTranslationsById).toHaveBeenCalledWith('event-1', translations)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/[locale]/admin/events', 'page')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/[locale]/event/[slug]', 'page')
    expect(mocks.updateTag).toHaveBeenCalledWith(cacheTags.eventsList)
    expect(mocks.updateTag).toHaveBeenCalledWith(cacheTags.event('event-slug'))
    expect(mocks.updateTag).toHaveBeenCalledWith(cacheTags.events('admin-1'))
  })

  it('rejects an incomplete locale payload before writing translations', async () => {
    const result = await updateEventTranslationsAction('event-1', {
      pt: 'Título',
    } as Record<NonDefaultLocale, string>)

    expect(result.success).toBe(false)
    expect(mocks.getCurrentUser).not.toHaveBeenCalled()
    expect(mocks.updateEventTranslationsById).not.toHaveBeenCalled()
  })

  it('rejects non-admin users before writing translations', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(null)

    await expect(updateEventTranslationsAction('event-1', completeTranslations({ pt: 'Título' }))).resolves.toEqual({
      success: false,
      error: 'Unauthorized. Admin access required.',
    })
    expect(mocks.updateEventTranslationsById).not.toHaveBeenCalled()
  })
})
