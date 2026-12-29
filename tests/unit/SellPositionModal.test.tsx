import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, mock } from 'bun:test'

import SellPositionModal from '@/app/[locale]/(platform)/_components/SellPositionModal'

void mock.module('next-intl', () => ({
  useExtracted: () => (message: string) => message,
}))

void mock.module('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }))

describe('sell position modal', () => {
  it('disables trade actions until verified metadata is ready, without blocking other callers', () => {
    const onEditOrder = mock()
    const onCashOut = mock()
    const props = {
      open: true,
      onOpenChange: mock(),
      outcomeLabel: 'Yes',
      outcomeShortLabel: 'Market',
      shares: 10,
      filledShares: 10,
      avgPriceCents: 40,
      receiveAmount: 4,
      onEditOrder,
      onCashOut,
    }
    const { rerender } = render(<SellPositionModal {...props} isTradeReady={false} />)
    const edit = screen.getByRole('button', { name: 'Edit order' })
    const cashOut = screen.getByRole('button', { name: /Cash out/ })
    expect(edit).toBeDisabled()
    expect(cashOut).toBeDisabled()
    fireEvent.click(edit)
    fireEvent.click(cashOut)
    expect(onEditOrder).not.toHaveBeenCalled()
    expect(onCashOut).not.toHaveBeenCalled()

    rerender(<SellPositionModal {...props} isTradeReady />)
    expect(edit).toBeEnabled()
    expect(cashOut).toBeEnabled()
    fireEvent.click(edit)
    expect(onEditOrder).toHaveBeenCalledWith(10)

    rerender(<SellPositionModal {...props} />)
    expect(edit).toBeEnabled()
    expect(cashOut).toBeEnabled()
  })
})
