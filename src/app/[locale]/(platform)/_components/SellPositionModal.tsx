'use client'

import { useExtracted } from 'next-intl'
import { useCallback, useMemo, useState } from 'react'

import type { NormalizedBookLevel } from '@/lib/order-panel-utils'

import EventIconImage from '@/components/EventIconImage'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Drawer, DrawerContent } from '@/components/ui/drawer'
import { Slider } from '@/components/ui/slider'
import { useIsMobile } from '@/hooks/useIsMobile'
import { ORDER_SIDE } from '@/lib/constants'
import { formatCentsLabel, formatCurrency, formatSharesLabel } from '@/lib/formatters'
import { calculateMarketFill } from '@/lib/order-panel-utils'
import { cn } from '@/lib/utils'

function resolveSelectedShares(totalShares: number, sellPercent: number) {
  if (!(totalShares > 0) || sellPercent <= 0) {
    return 0
  }

  const scaled = Number(((totalShares * sellPercent) / 100).toFixed(4))
  return Number.isFinite(scaled) && scaled > 0 ? scaled : 0
}

interface SellPositionModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  outcomeLabel: string
  outcomeShortLabel: string
  outcomeIconUrl?: string | null
  fallbackIconUrl?: string | null
  shares: number
  filledShares: number | null
  avgPriceCents: number | null
  receiveAmount: number | null
  sellBids?: NormalizedBookLevel[]
  isTradeReady?: boolean
  onCashOut: (shares: number) => void
  onEditOrder: (shares: number) => void
  onSharesChange?: (shares: number) => void
}

const PROGRESS_STOPS = [0, 25, 50, 75, 100]

function useSellPercent({
  safeShares,
  onSharesChange,
}: {
  safeShares: number
  onSharesChange?: (shares: number) => void
}) {
  const [sellPercent, setSellPercent] = useState(100)
  const selectedShares = useMemo(() => resolveSelectedShares(safeShares, sellPercent), [safeShares, sellPercent])
  const handleSellPercentChange = useCallback(
    (nextSellPercent: number) => {
      setSellPercent(nextSellPercent)
      onSharesChange?.(resolveSelectedShares(safeShares, nextSellPercent))
    },
    [onSharesChange, safeShares],
  )

  return { sellPercent, selectedShares, handleSellPercentChange }
}

function useSellPreview({
  avgPriceCents,
  receiveAmount,
  safeFilledShares,
  safeShares,
  selectedShares,
  sellBids,
}: {
  avgPriceCents: number | null
  receiveAmount: number | null
  safeFilledShares: number | null
  safeShares: number
  selectedShares: number
  sellBids: NormalizedBookLevel[]
}) {
  return useMemo(() => {
    if (!(selectedShares > 0)) {
      return {
        filledShares: 0,
        avgPriceCents: 0,
        receiveAmount: 0,
      }
    }

    if (sellBids.length > 0) {
      const fill = calculateMarketFill(ORDER_SIDE.SELL, selectedShares, sellBids, [])
      return {
        filledShares: fill.filledShares,
        avgPriceCents: fill.avgPriceCents ?? null,
        receiveAmount: fill.totalCost,
      }
    }

    const fallbackFilledShares = safeFilledShares != null ? Math.min(safeFilledShares, selectedShares) : selectedShares
    const ratio = safeShares > 0 ? selectedShares / safeShares : 0
    const fallbackReceive =
      typeof receiveAmount === 'number' && Number.isFinite(receiveAmount)
        ? Number((receiveAmount * ratio).toFixed(4))
        : 0
    const fallbackAvgPriceCents =
      typeof avgPriceCents === 'number' && Number.isFinite(avgPriceCents) ? avgPriceCents : null

    return {
      filledShares: fallbackFilledShares,
      avgPriceCents: fallbackAvgPriceCents,
      receiveAmount: fallbackReceive,
    }
  }, [avgPriceCents, receiveAmount, safeFilledShares, safeShares, selectedShares, sellBids])
}

export default function SellPositionModal({
  open,
  onOpenChange,
  outcomeLabel,
  outcomeShortLabel,
  outcomeIconUrl,
  fallbackIconUrl,
  shares,
  filledShares,
  avgPriceCents,
  receiveAmount,
  sellBids = [],
  isTradeReady = true,
  onCashOut,
  onEditOrder,
  onSharesChange,
}: SellPositionModalProps) {
  const t = useExtracted()
  const isMobile = useIsMobile()

  const iconUrl = outcomeIconUrl || fallbackIconUrl || ''
  const safeShares = Number.isFinite(shares) ? shares : 0
  const safeFilledShares = Number.isFinite(filledShares) ? filledShares : null
  const { sellPercent, selectedShares, handleSellPercentChange } = useSellPercent({ safeShares, onSharesChange })

  const sellPreview = useSellPreview({
    avgPriceCents,
    receiveAmount,
    safeFilledShares,
    safeShares,
    selectedShares,
    sellBids,
  })

  const hasPartialFill = sellPreview.filledShares > 0 && sellPreview.filledShares + 1e-6 < selectedShares
  const sharesLabel = formatSharesLabel(selectedShares)
  const filledSharesLabel = formatSharesLabel(sellPreview.filledShares)
  const avgPriceDollars =
    typeof sellPreview.avgPriceCents === 'number' && Number.isFinite(sellPreview.avgPriceCents)
      ? sellPreview.avgPriceCents / 100
      : null
  const avgPriceLabel = formatCentsLabel(avgPriceDollars, { fallback: selectedShares <= 0 ? '0¢' : '—' })
  const receiveLabel = formatCurrency(sellPreview.receiveAmount, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  const canCashOut = isTradeReady && sellPreview.filledShares > 0 && sellPreview.receiveAmount > 0

  const body = (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        {iconUrl ? (
          <EventIconImage src={iconUrl} alt={outcomeLabel} sizes="64px" containerClassName="size-16 rounded-md" />
        ) : (
          <div
            className={cn(
              `flex size-16 items-center justify-center rounded-md bg-muted text-sm font-semibold text-muted-foreground`,
            )}
          >
            {outcomeLabel.slice(0, 1)}
          </div>
        )}
        <div className="min-w-0 text-left">
          <div className="text-xl font-semibold text-foreground">{t('Sell {outcome}', { outcome: outcomeLabel })}</div>
          <div className="line-clamp-2 text-sm text-muted-foreground">{outcomeShortLabel}</div>
        </div>
      </div>

      <div className="space-y-1 text-left">
        <div className="text-lg font-semibold text-foreground">
          {t('Receive')} <span className="text-yes">{receiveLabel}</span>
        </div>
        <div className="text-sm text-muted-foreground">
          {t('Selling {shares} shares @ {price}', {
            shares: hasPartialFill ? `${filledSharesLabel} of ${sharesLabel}` : sharesLabel,
            price: avgPriceLabel,
          })}
        </div>
      </div>

      <div className="space-y-5">
        <div className="space-y-2 px-3">
          <div className="relative h-5 w-full">
            <Slider
              min={0}
              max={100}
              step={1}
              value={sellPercent}
              className="h-full"
              controlClassName="h-full"
              trackClassName="h-1 bg-muted-foreground"
              thumbClassName="size-5 border-2 border-primary bg-primary shadow-sm"
              thumbAriaLabel={t('Sell percentage')}
              trackChildren={PROGRESS_STOPS.map((stop) => {
                const isFilled = sellPercent >= stop
                return (
                  <span
                    key={stop}
                    aria-hidden
                    className={cn(
                      'pointer-events-none absolute top-1/2 block size-2 -translate-1/2 rounded-full',
                      isFilled ? 'bg-primary' : 'bg-muted-foreground',
                    )}
                    style={{ left: `${stop}%` }}
                  />
                )
              })}
              onValueChange={handleSellPercentChange}
            />
          </div>
          <div className="relative h-4 text-xs font-semibold">
            {PROGRESS_STOPS.map((stop) => (
              <span
                key={`label-${stop}`}
                className={cn(
                  'absolute top-0 -translate-x-1/2',
                  sellPercent >= stop ? 'text-primary' : 'text-muted-foreground',
                )}
                style={{ left: `${stop}%` }}
              >
                {stop}%
              </span>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-11 border-border/70 bg-transparent text-sm font-semibold text-foreground hover:bg-muted/40"
            onClick={() => onEditOrder(selectedShares)}
            disabled={!isTradeReady}
          >
            {t('Edit order')}
          </Button>
          <Button
            type="button"
            className="h-11 border-0 bg-primary text-sm font-semibold text-primary-foreground hover:bg-primary/90"
            onClick={() => onCashOut(selectedShares)}
            disabled={!canCashOut}
          >
            {t('Cash out {amount}', { amount: receiveLabel })}
          </Button>
        </div>
      </div>
    </div>
  )

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent className="max-h-[90vh] w-full bg-background px-4 pt-4 pb-6">{body}</DrawerContent>
      </Drawer>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-88 bg-background p-6">{body}</DialogContent>
    </Dialog>
  )
}
