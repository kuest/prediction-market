import { expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { selectAdminClientMessages, selectPublicClientMessages } from '@/i18n/client-messages'

import { collectAdminOnlyMessageIds } from '../../scripts/admin-message-ids'

it('removes only explicitly identified admin messages from the public catalog', () => {
  expect(
    selectPublicClientMessages({ private: 'Admin', shared: 'Both', unknown: 'New' }, new Set(['private'])),
  ).toEqual({
    shared: 'Both',
    unknown: 'New',
  })
})

it('keeps shared messages and admin components reachable from public routes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kuest-client-messages-test-'))
  try {
    const admin = join(root, 'src/app/[locale]/admin')
    await mkdir(admin, { recursive: true })
    await mkdir(join(root, 'docs'))
    function source(message: string) {
      return `import { useExtracted } from 'next-intl'; export default function View(){const t=useExtracted();return t('${message}');}`
    }
    await writeFile(join(admin, 'Private.tsx'), source('Only administrative'))
    await writeFile(join(admin, 'Shared.tsx'), source('Shared component'))
    await writeFile(join(admin, 'Same.tsx'), source('Shared literal'))
    await writeFile(join(root, 'src/Public.tsx'), `import '@/app/[locale]/admin/Shared'; ${source('Shared literal')}`)

    const excluded = await collectAdminOnlyMessageIds(root)
    expect(excluded).toHaveLength(1)

    await writeFile(join(root, 'src/Public.tsx'), "const page = 'private'; void import(page)")
    expect(await collectAdminOnlyMessageIds(root)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('partitions the admin supplement without duplicating public or unknown messages', () => {
  const messages = { private: 'Admin', shared: 'Both', unknown: 'New' }
  const ids = new Set(['private'])
  expect(selectAdminClientMessages(messages, ids)).toEqual({ private: 'Admin' })
  expect({ ...selectPublicClientMessages(messages, ids), ...selectAdminClientMessages(messages, ids) }).toEqual(
    messages,
  )
  expect(selectAdminClientMessages(messages, new Set())).toEqual({})
})
