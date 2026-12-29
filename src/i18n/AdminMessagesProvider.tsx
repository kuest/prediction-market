'use client'

import type { AbstractIntlMessages } from 'next-intl'
import type { ReactNode } from 'react'

import { NextIntlClientProvider, useLocale, useMessages } from 'next-intl'
import { useMemo } from 'react'

export default function AdminMessagesProvider({
  children,
  messages,
}: {
  children: ReactNode
  messages: AbstractIntlMessages
}) {
  const locale = useLocale()
  const publicMessages = useMessages()
  const mergedMessages = useMemo(() => ({ ...publicMessages, ...messages }), [publicMessages, messages])

  return (
    <NextIntlClientProvider locale={locale} messages={mergedMessages}>
      {children}
    </NextIntlClientProvider>
  )
}
