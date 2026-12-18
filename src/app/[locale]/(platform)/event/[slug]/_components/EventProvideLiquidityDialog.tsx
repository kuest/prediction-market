'use client'

import type { InfiniteData } from '@tanstack/react-query'

import { useQueryClient } from '@tanstack/react-query'
import { BotIcon, MinusIcon, PlusIcon, TriangleAlertIcon } from 'lucide-react'
import { useExtracted, useLocale } from 'next-intl'
import { useMemo, useState } from 'react'
import { useSignTypedData } from 'wagmi'

import type { PortfolioUserOpenOrder } from '@/app/[locale]/(platform)/portfolio/_types/PortfolioOpenOrdersTypes'
import type { SubmitOrderArgs } from '@/lib/orders'
import type { Market } from '@/types'

import { useTradingOnboarding } from '@/app/[locale]/(platform)/_providers/TradingOnboardingProvider'
import EventTradeToast from '@/app/[locale]/(platform)/event/[slug]/_components/EventTradeToast'
import ResponsiveTradingDialog from '@/app/[locale]/(platform)/event/[slug]/_components/ResponsiveTradingDialog'
import { buildUserOpenOrdersQueryKey } from '@/app/[locale]/(platform)/event/[slug]/_hooks/useUserOpenOrdersQuery'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { toast } from '@/components/ui/toast'
import { useAffiliateOrderMetadata } from '@/hooks/useAffiliateOrderMetadata'
import { DEPOSIT_WALLET_BALANCE_QUERY_KEY, useBalance } from '@/hooks/useBalance'
import { useOutcomeLabel } from '@/hooks/useOutcomeLabel'
import { useSignaturePromptRunner } from '@/hooks/useSignaturePromptRunner'
import { Link } from '@/i18n/navigation'
import { MAX_AMOUNT_INPUT } from '@/lib/amount-input'
import { addressToBuilderCode } from '@/lib/builder-code'
import { CLOB_ORDER_TYPE, getExchangeEip712Domain, ORDER_SIDE, ORDER_TYPE, OUTCOME_INDEX } from '@/lib/constants'
import {
  buildLiquidityLadder,
  canProvideMarketLiquidity,
  getLiquidityLadderPreview,
  getLiquidityLadderRequiredBalance,
  MAX_LIQUIDITY_LADDER_LEVELS,
} from '@/lib/liquidity-ladder'
import { isCurrentNegRiskAdapterAddress, resolveNegRiskAdapterAddressFromMetadata } from '@/lib/neg-risk-adapter'
import {
  buildOptimisticOpenOrder,
  prependOpenOrderToInfiniteData,
  updateQueryDataWhere,
} from '@/lib/optimistic-trading'
import { buildOrderPayload, submitOrders } from '@/lib/orders'
import { signOrderPayload } from '@/lib/orders/signing'
import { isTradingAuthRequiredError } from '@/lib/trading-auth/errors'
import { refreshTradingPositionsAfterMutation } from '@/lib/trading-cache'
import { cn } from '@/lib/utils'
import { isUserRejectedRequestError, normalizeAddress } from '@/lib/wallet'
import { useUser } from '@/stores/useUser'

interface EventProvideLiquidityDialogProps {
  open: boolean
  market: Market
  eventSlug: string
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
}

const DEFAULT_LIQUIDITY_BUDGET = '100'

type NumericDraftSetter = (value: string) => void

function sanitizeDecimalDraft(rawValue: string, setValue: NumericDraftSetter) {
  const normalized = rawValue.replace(/,/g, '.').replace(/[^0-9.]/g, '')
  const [whole = '', ...fractionParts] = normalized.split('.')
  const fraction = fractionParts.join('').slice(0, 2)
  const nextValue = fractionParts.length > 0 ? `${whole.slice(0, 9)}.${fraction}` : whole.slice(0, 9)
  const numericValue = Number.parseFloat(nextValue)

  if (!Number.isFinite(numericValue) || numericValue <= MAX_AMOUNT_INPUT) {
    setValue(nextValue)
  }
}

function formatCurrency(value: number) {
  return value.toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

export default function EventProvideLiquidityDialog({
  open,
  market,
  eventSlug,
  onOpenChange,
  onSuccess,
}: EventProvideLiquidityDialogProps) {
  const t = useExtracted()
  const startingPriceLabel = t({ id: 'liquidityStartingPrice', message: 'Starting price' })
  const locale = useLocale()
  const queryClient = useQueryClient()
  const user = useUser()
  const { ensureTradingReady, openTradeRequirements } = useTradingOnboarding()
  const { balance, isLoadingBalance, isBalanceError, refetchBalance } = useBalance({ enabled: open })
  const affiliateMetadata = useAffiliateOrderMetadata()
  const normalizeOutcomeLabel = useOutcomeLabel()
  const { signTypedDataAsync } = useSignTypedData()
  const { runWithSignaturePrompt } = useSignaturePromptRunner()
  const [budget, setBudget] = useState(DEFAULT_LIQUIDITY_BUDGET)
  const [centerPriceCents, setCenterPriceCents] = useState(50)
  const [levelsPerSide, setLevelsPerSide] = useState(3)
  const [priceStepCents, setPriceStepCents] = useState(2)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [signatureProgress, setSignatureProgress] = useState(0)

  const yesOutcome = market.outcomes.find((outcome) => outcome.outcome_index === OUTCOME_INDEX.YES)
  const noOutcome = market.outcomes.find((outcome) => outcome.outcome_index === OUTCOME_INDEX.NO)
  const primaryOutcomeLabel = yesOutcome
    ? normalizeOutcomeLabel(yesOutcome.outcome_text) || yesOutcome.outcome_text
    : ''
  const secondaryOutcomeLabel = noOutcome ? normalizeOutcomeLabel(noOutcome.outcome_text) || noOutcome.outcome_text : ''
  const numericBudget = Number.parseFloat(budget)
  const ladderOrders = useMemo(
    () =>
      buildLiquidityLadder({
        centerPriceCents,
        levelsPerSide,
        priceStepCents,
        budgetUsdc: numericBudget,
      }),
    [centerPriceCents, levelsPerSide, numericBudget, priceStepCents],
  )
  const requiredBalance = getLiquidityLadderRequiredBalance(ladderOrders)
  const noPriceCents = 100 - centerPriceCents
  const primaryOrders = getLiquidityLadderPreview(ladderOrders, OUTCOME_INDEX.YES)
  const secondaryOrders = getLiquidityLadderPreview(ladderOrders, OUTCOME_INDEX.NO)
  const builderCode = addressToBuilderCode(affiliateMetadata.referrerAddress)
  const negRiskAdapterAddress = resolveNegRiskAdapterAddressFromMetadata(market.metadata, market.condition?.oracle)
  const isNegRiskMarket = Boolean(market.neg_risk || isCurrentNegRiskAdapterAddress(negRiskAdapterAddress))
  const availableBalance = Number.isFinite(balance.raw) ? Math.max(0, balance.raw) : 0
  const hasDepositWallet = Boolean(user?.deposit_wallet_address)
  const hasInsufficientBalance = Boolean(
    hasDepositWallet && !isLoadingBalance && !isBalanceError && requiredBalance > availableBalance + 1e-8,
  )

  const validationError = (() => {
    if (!yesOutcome?.token_id || !noOutcome?.token_id) {
      return t('This market cannot be used for liquidity provisioning.')
    }
    if (isBalanceError) {
      return t('Could not validate USDC balance right now.')
    }
    if (ladderOrders.length === 0) {
      return t('Invalid amount')
    }
    if (isNegRiskMarket && !isCurrentNegRiskAdapterAddress(negRiskAdapterAddress)) {
      return t('This action is currently unavailable for this market.')
    }
    if (hasInsufficientBalance) {
      return t('You need {required} available for the buy orders.', {
        required: formatCurrency(requiredBalance),
      })
    }
    return null
  })()

  function resetForm() {
    setBudget(DEFAULT_LIQUIDITY_BUDGET)
    setCenterPriceCents(50)
    setLevelsPerSide(3)
    setPriceStepCents(2)
    setIsSubmitting(false)
    setSignatureProgress(0)
  }

  function handleOpenChange(nextOpen: boolean) {
    if (isSubmitting) {
      return
    }
    if (!nextOpen) {
      resetForm()
    }
    onOpenChange(nextOpen)
  }

  async function handleSubmit() {
    if (validationError || !yesOutcome || !noOutcome || !canProvideMarketLiquidity(market, Date.now())) {
      if (!validationError) {
        toast.error(t('This market is no longer accepting liquidity.'))
      }
      return
    }
    if (!ensureTradingReady()) {
      return
    }

    const makerAddress = normalizeAddress(user?.deposit_wallet_address)
    if (!user || !makerAddress) {
      openTradeRequirements({ forceTradingAuth: true })
      return
    }
    const userId = user.id

    setSignatureProgress(0)
    setIsSubmitting(true)

    try {
      const orderDomain = getExchangeEip712Domain(isNegRiskMarket)
      const signedOrders: SubmitOrderArgs[] = []

      for (const [index, ladderOrder] of ladderOrders.entries()) {
        const orderOutcome = ladderOrder.outcomeIndex === OUTCOME_INDEX.YES ? yesOutcome : noOutcome
        const payload = buildOrderPayload({
          makerAddress,
          outcome: orderOutcome,
          side: ORDER_SIDE.BUY,
          orderType: ORDER_TYPE.LIMIT,
          amount: '',
          limitPrice: ladderOrder.priceCents.toString(),
          limitShares: ladderOrder.shares.toString(),
          builder: builderCode,
        })
        const signatureNumber = index + 1
        const signature = await runWithSignaturePrompt(
          () =>
            signOrderPayload({
              payload,
              domain: orderDomain,
              signTypedDataAsync,
            }),
          {
            title: t('Sign order · {current}/{total}', {
              current: signatureNumber.toString(),
              total: ladderOrders.length.toString(),
            }),
          },
        )

        signedOrders.push({
          order: payload,
          signature,
          orderType: ORDER_TYPE.LIMIT,
          clobOrderType: CLOB_ORDER_TYPE.GTC,
          postOnly: true,
          conditionId: market.condition_id,
          slug: eventSlug,
          locale,
        })
        setSignatureProgress(signatureNumber)
      }

      const result = await submitOrders(signedOrders)
      if (result.error) {
        if (isTradingAuthRequiredError(result.error)) {
          resetForm()
          onOpenChange(false)
          openTradeRequirements({ forceTradingAuth: true })
          return
        }
        toast.error(result.error)
        return
      }

      const failedOrders = result.results?.filter((orderResult) => orderResult.error) ?? []
      const successfulOrders = (result.results?.length ?? 0) - failedOrders.length
      const openOrdersQueryKey = buildUserOpenOrdersQueryKey(userId, eventSlug, market.condition_id)
      const eventOpenOrdersQueryKey = buildUserOpenOrdersQueryKey(userId, eventSlug)

      result.results?.forEach((orderResult, index) => {
        if (orderResult.error) {
          return
        }

        const ladderOrder = ladderOrders[index]
        const orderOutcome = ladderOrder.outcomeIndex === OUTCOME_INDEX.YES ? yesOutcome : noOutcome
        const optimisticOrder = buildOptimisticOpenOrder({
          id: orderResult.orderId ?? signedOrders[index].order.salt.toString(),
          side: 'buy',
          type: CLOB_ORDER_TYPE.GTC,
          price: ladderOrder.priceCents / 100,
          shares: ladderOrder.shares,
          totalValue: (ladderOrder.shares * ladderOrder.priceCents) / 100,
          outcomeIndex: ladderOrder.outcomeIndex,
          outcomeText: orderOutcome.outcome_text,
          conditionId: market.condition_id,
          marketTitle: market.short_title || market.title,
          marketSlug: market.slug,
          eventSlug,
          iconUrl: market.icon_url,
        })

        queryClient.setQueryData<InfiniteData<{ data: PortfolioUserOpenOrder[]; next_cursor: string }>>(
          openOrdersQueryKey,
          (current) => prependOpenOrderToInfiniteData(current, optimisticOrder),
        )
        queryClient.setQueryData<InfiniteData<{ data: PortfolioUserOpenOrder[]; next_cursor: string }>>(
          eventOpenOrdersQueryKey,
          (current) => prependOpenOrderToInfiniteData(current, optimisticOrder),
        )
        updateQueryDataWhere<InfiniteData<{ data: PortfolioUserOpenOrder[]; next_cursor: string }>>(
          queryClient,
          ['public-open-orders', makerAddress],
          (currentQueryKey) => currentQueryKey[1] === makerAddress,
          (current) => prependOpenOrderToInfiniteData(current, optimisticOrder),
        )
      })

      refreshTradingPositionsAfterMutation(queryClient)
      function refreshOpenOrdersAndBooks() {
        return Promise.all([
          queryClient.invalidateQueries({
            queryKey: openOrdersQueryKey,
          }),
          queryClient.invalidateQueries({
            queryKey: eventOpenOrdersQueryKey,
          }),
          queryClient.invalidateQueries({
            queryKey: ['public-open-orders', makerAddress],
          }),
          queryClient.invalidateQueries({
            queryKey: ['orderbook-summary'],
          }),
          queryClient.invalidateQueries({
            queryKey: [DEPOSIT_WALLET_BALANCE_QUERY_KEY],
          }),
        ])
      }
      void queryClient.invalidateQueries({ queryKey: ['orderbook-summary'] })
      void queryClient.invalidateQueries({ queryKey: [DEPOSIT_WALLET_BALANCE_QUERY_KEY] })
      for (const delay of [15_000, 60_000]) {
        globalThis.setTimeout(() => {
          void refreshOpenOrdersAndBooks()
        }, delay)
      }

      if (failedOrders.length > 0) {
        toast.warning(
          t('{successful} of {total} liquidity orders were added.', {
            successful: successfulOrders.toString(),
            total: ladderOrders.length.toString(),
          }),
          {
            content: (
              <EventTradeToast title={market.short_title || market.title} marketImage={market.icon_url ?? undefined} />
            ),
          },
        )
      } else {
        toast.success(
          t('Liquidity added with {count} orders.', {
            count: ladderOrders.length.toString(),
          }),
          {
            content: (
              <EventTradeToast title={market.short_title || market.title} marketImage={market.icon_url ?? undefined} />
            ),
          },
        )
      }

      onSuccess?.()
      resetForm()
      onOpenChange(false)
    } catch (error) {
      console.error('Failed to provide liquidity.', error)
      if (isUserRejectedRequestError(error)) {
        toast.info(t('Liquidity signing was cancelled.'))
      } else {
        toast.error(t('We could not add liquidity. Please check your positions and try again.'))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <ResponsiveTradingDialog
      open={open}
      title={t('Provide initial liquidity')}
      onOpenChange={handleOpenChange}
      compactTop
    >
      <div className="grid max-h-[62vh] gap-5 overflow-y-auto pr-1">
        <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] grid-rows-[auto_auto] gap-x-3 gap-y-1.5">
          <LiquidityInput
            id="liquidity-budget"
            label={t({ id: 'liquidityBudget', message: 'Liquidity budget' })}
            value={budget}
            prefix="$"
            unit={t({ id: 'liquidityBudgetUnit', message: 'US dollars (USDC)' })}
            onStep={(direction) =>
              setBudget(
                String(
                  Math.min(
                    MAX_AMOUNT_INPUT,
                    Math.max(0, Math.round(((numericBudget || 0) + direction * 10) * 100) / 100),
                  ),
                ),
              )
            }
            disabled={isSubmitting}
            onChange={(value) => sanitizeDecimalDraft(value, setBudget)}
          />
          <LiquidityIntegerInput
            id="liquidity-levels"
            label={t('Levels per side')}
            value={levelsPerSide}
            maximum={MAX_LIQUIDITY_LADDER_LEVELS}
            disabled={isSubmitting}
            onChange={setLevelsPerSide}
          />
          <LiquidityIntegerInput
            id="liquidity-price-step"
            label={t('Price step')}
            value={priceStepCents}
            maximum={25}
            suffix="¢"
            unit={t({ id: 'liquidityPriceStepUnit', message: 'Cents' })}
            disabled={isSubmitting}
            onChange={setPriceStepCents}
          />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold">{startingPriceLabel}</div>
          <div className="flex justify-between gap-2 text-[11px] font-semibold">
            <span className="truncate text-yes">
              {primaryOutcomeLabel} {centerPriceCents}%
            </span>
            <span className="truncate text-right text-no">
              {secondaryOutcomeLabel} {noPriceCents}%
            </span>
          </div>
          <Slider
            min={1}
            max={99}
            step={1}
            value={centerPriceCents}
            disabled={isSubmitting}
            thumbAriaLabel={startingPriceLabel}
            trackClassName="h-2 bg-transparent"
            indicatorClassName="hidden"
            thumbClassName="border-2 border-background bg-foreground"
            trackStyle={{
              background: `
                linear-gradient(
                  to right,
                  var(--yes) 0%,
                  var(--yes) ${Math.max(0, centerPriceCents - 1)}%,
                  var(--no) ${Math.min(100, centerPriceCents + 1)}%,
                  var(--no) 100%
                )
              `,
            }}
            trackChildren={
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-1/2 h-3 w-px -translate-1/2 bg-white/90"
              />
            }
            onValueChange={setCenterPriceCents}
          />
        </div>

        <div className="space-y-2 border-t border-border/60 pt-4">
          <h3 className="text-xs font-semibold">
            {t('Order Book')}
            {' · '}
            {t('Preview')}
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <SimulatedOrderBook
              outcomeLabel={primaryOutcomeLabel}
              centerPriceCents={centerPriceCents}
              orders={primaryOrders}
            />
            <SimulatedOrderBook
              secondary
              outcomeLabel={secondaryOutcomeLabel}
              centerPriceCents={noPriceCents}
              orders={secondaryOrders}
            />
          </div>
        </div>

        <div className="sticky bottom-0 z-20 -mx-1 space-y-2 bg-background/95 px-1 py-2 backdrop-blur-sm">
          {validationError && (
            <div
              className={cn(
                `flex animate-order-shake items-center justify-center gap-2 text-center text-sm font-semibold text-orange-500`,
              )}
            >
              <TriangleAlertIcon className="size-4 shrink-0" />
              <span>{validationError}</span>
              {isBalanceError && (
                <button type="button" className="underline underline-offset-2" onClick={() => void refetchBalance()}>
                  {t('Retry')}
                </button>
              )}
            </div>
          )}

          <Button
            type="button"
            size="outcome"
            className="w-full text-base font-bold"
            disabled={isSubmitting || isLoadingBalance || Boolean(validationError)}
            onClick={() => void handleSubmit()}
          >
            {isSubmitting
              ? t({
                  id: '01kCpU',
                  message: 'Signing orders · {current}/{total}',
                  values: {
                    current: signatureProgress.toString(),
                    total: ladderOrders.length.toString(),
                  },
                })
              : t({
                  id: 'createLiquidityOrders',
                  message: 'Create {count, plural, one {# order} other {# orders}}',
                  values: { count: ladderOrders.length },
                })}
          </Button>
        </div>

        <div className="flex items-start gap-2 border-t pt-3 text-[11px]/relaxed text-muted-foreground">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border">
            <BotIcon className="size-5" />
          </span>
          <p>
            {t.rich({
              id: 'B5xQfU',
              message:
                'Use this tool to seed low-volume markets and a <bot>market-making bot</bot> for ongoing liquidity.',
              values: {
                bot: (chunks) => (
                  <Link
                    href="/settings/sdks"
                    className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                  >
                    {chunks}
                  </Link>
                ),
              },
            })}
          </p>
        </div>
      </div>
    </ResponsiveTradingDialog>
  )
}

function LiquidityInput({
  id,
  label,
  value,
  prefix,
  suffix,
  unit,
  disabled,
  onChange,
  onStep,
}: {
  id: string
  label: string
  value: string
  prefix?: string
  suffix?: string
  unit?: string
  disabled: boolean
  onChange: (value: string) => void
  onStep: (direction: -1 | 1) => void
}) {
  return (
    <div className="row-span-2 grid min-w-0 grid-rows-subgrid">
      <label id={id + '-label'} htmlFor={id} className="text-xs font-semibold">
        {label}
      </label>
      <div className="flex h-11 items-center gap-0.5 overflow-hidden rounded-md border border-input focus-within:ring-1 focus-within:ring-ring">
        <button
          type="button"
          aria-label={label + ' −'}
          disabled={disabled}
          onClick={() => onStep(-1)}
          className="grid h-full w-7 shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 sm:w-9"
        >
          <MinusIcon aria-hidden className="size-3.5" />
        </button>
        <label
          htmlFor={id}
          className="flex h-full min-w-0 flex-1 cursor-text items-center justify-center text-xs font-medium tabular-nums"
        >
          {prefix && <span aria-hidden>{prefix}</span>}
          <span className="relative inline-flex min-w-0 overflow-hidden">
            <span aria-hidden className="invisible h-8 leading-8 whitespace-pre">
              {value || '0'}
            </span>
            <Input
              id={id}
              aria-labelledby={id + '-label'}
              aria-describedby={unit ? id + '-unit' : undefined}
              value={value}
              inputMode={prefix ? 'decimal' : 'numeric'}
              disabled={disabled}
              className="absolute inset-0 h-8 rounded-none border-0 bg-transparent p-0 text-center text-xs font-medium tabular-nums shadow-none focus-visible:border-none focus-visible:ring-0 md:text-xs"
              onChange={(event) => onChange(event.currentTarget.value)}
            />
          </span>
          {suffix && <span aria-hidden>{suffix}</span>}
        </label>
        <button
          type="button"
          aria-label={label + ' +'}
          disabled={disabled}
          onClick={() => onStep(1)}
          className="grid h-full w-7 shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 sm:w-9"
        >
          <PlusIcon aria-hidden className="size-3.5" />
        </button>
      </div>
      {unit && (
        <span id={id + '-unit'} className="sr-only">
          {unit}
        </span>
      )}
    </div>
  )
}

function LiquidityIntegerInput({
  id,
  label,
  value,
  maximum,
  suffix,
  unit,
  disabled,
  onChange,
}: {
  id: string
  label: string
  value: number
  maximum: number
  suffix?: string
  unit?: string
  disabled: boolean
  onChange: (value: number) => void
}) {
  function setValue(draft: string) {
    const nextValue = Number(draft)
    if (Number.isFinite(nextValue)) {
      onChange(Math.min(maximum, Math.max(1, Math.round(nextValue))))
    }
  }
  return (
    <LiquidityInput
      id={id}
      label={label}
      value={String(value)}
      suffix={suffix}
      unit={unit}
      disabled={disabled}
      onChange={setValue}
      onStep={(direction) => setValue(String(value + direction))}
    />
  )
}

function SimulatedOrderBook({
  outcomeLabel,
  centerPriceCents,
  orders,
  secondary,
}: {
  outcomeLabel: string
  centerPriceCents: number
  secondary?: boolean
  orders: Array<{ side: 'buy' | 'sell'; priceCents: number; shares: number }>
}) {
  const t = useExtracted()
  const asks = buildCumulativePreviewRows(orders, 'sell')
  const bids = buildCumulativePreviewRows(orders, 'buy')
  const maximumCumulativeValue = Math.max(
    0,
    ...asks.map((order) => order.cumulativeValue),
    ...bids.map((order) => order.cumulativeValue),
  )

  return (
    <div className="overflow-hidden rounded-xl border bg-background">
      <div
        className={cn('truncate px-2 py-2 text-left text-xs font-semibold', secondary ? 'text-no' : 'text-yes')}
        title={outcomeLabel}
      >
        {outcomeLabel}
      </div>
      <div className="grid grid-cols-3 border-b px-2 py-1.5 text-2xs font-medium text-muted-foreground">
        <span>{t('Price')}</span>
        <span className="text-right">{t('Shares')}</span>
        <span className="text-right">{t('Total')}</span>
      </div>
      {asks.map((order) => (
        <SimulatedOrderBookRow
          key={`ask-${order.priceCents}`}
          order={order}
          maximumCumulativeValue={maximumCumulativeValue}
        />
      ))}
      <div className="flex items-center justify-center border-y bg-muted/50 py-1.5 text-xs font-bold">
        {centerPriceCents}¢
      </div>
      {bids.map((order) => (
        <SimulatedOrderBookRow
          key={`bid-${order.priceCents}`}
          order={order}
          maximumCumulativeValue={maximumCumulativeValue}
        />
      ))}
    </div>
  )
}

function SimulatedOrderBookRow({
  order,
  maximumCumulativeValue,
}: {
  order: CumulativePreviewRow
  maximumCumulativeValue: number
}) {
  const widthPercentage =
    maximumCumulativeValue > 0 ? Math.max(12, (order.cumulativeValue / maximumCumulativeValue) * 100) : 0

  return (
    <div className="relative grid grid-cols-3 px-2 py-1.5 text-xs">
      <span
        aria-hidden
        className={cn('absolute inset-y-0 left-0', order.side === 'buy' ? 'bg-yes/8' : 'bg-no/8')}
        style={{ width: `${widthPercentage}%` }}
      />
      <span className={cn('relative font-semibold', order.side === 'buy' ? 'text-yes' : 'text-no')}>
        {order.priceCents}¢
      </span>
      <span className="relative text-right text-foreground">{order.shares}</span>
      <span className="relative text-right text-foreground">{formatCurrency(order.cumulativeValue)}</span>
    </div>
  )
}

interface CumulativePreviewRow {
  side: 'buy' | 'sell'
  priceCents: number
  shares: number
  cumulativeValue: number
}

function buildCumulativePreviewRows(
  orders: Array<{ side: 'buy' | 'sell'; priceCents: number; shares: number }>,
  side: 'buy' | 'sell',
): CumulativePreviewRow[] {
  const sideOrders = orders.filter((order) => order.side === side)
  const innerToOuter = [...sideOrders].sort((left, right) =>
    side === 'sell' ? left.priceCents - right.priceCents : right.priceCents - left.priceCents,
  )
  const cumulativeValueByPrice = new Map<number, number>()
  let cumulativeValue = 0

  innerToOuter.forEach((order) => {
    cumulativeValue += (order.shares * order.priceCents) / 100
    cumulativeValueByPrice.set(order.priceCents, cumulativeValue)
  })

  return [...sideOrders]
    .sort((left, right) => right.priceCents - left.priceCents)
    .map((order) => ({
      side: order.side,
      priceCents: order.priceCents,
      shares: order.shares,
      cumulativeValue: Number((cumulativeValueByPrice.get(order.priceCents) ?? 0).toFixed(6)),
    }))
}
