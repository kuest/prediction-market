import type { AbstractIntlMessages } from 'next-intl'
import 'server-only'

function getAdminOnlyMessageIds() {
  try {
    const ids: unknown = JSON.parse(process.env.KUEST_ADMIN_ONLY_MESSAGE_IDS ?? '[]')
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set<string>()
  }
}

const adminOnlyIds = getAdminOnlyMessageIds()

export function selectPublicClientMessages(
  messages: AbstractIntlMessages,
  excludedIds = adminOnlyIds,
): AbstractIntlMessages {
  return Object.fromEntries(Object.entries(messages).filter(([id]) => !excludedIds.has(id)))
}

export function selectAdminClientMessages(
  messages: AbstractIntlMessages,
  excludedIds = adminOnlyIds,
): AbstractIntlMessages {
  return Object.fromEntries(Object.entries(messages).filter(([id]) => excludedIds.has(id)))
}
