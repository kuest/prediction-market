import { revalidateTag } from 'next/cache'

import { cacheTags } from '@/lib/cache-tags'

export function invalidateEventTranslations(rows: Array<{ event_id: string; locale: string }>) {
  for (const row of rows) {
    revalidateTag(cacheTags.eventTranslation(row.event_id, row.locale), { expire: 0 })
  }
}
