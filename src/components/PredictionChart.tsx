'use client'

import type { PointerEvent as ReactPointerEvent, ReactElement, SetStateAction } from 'react'

import { useExtracted } from 'next-intl'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { DataPoint, PredictionChartCursorSnapshot, PredictionChartProps } from '@/types/PredictionChartTypes'

import {
  clusterAnnotationMarkers,
  PredictionChartAnnotationTooltip,
  resolveAnnotationMarkers,
} from '@/components/PredictionChartAnnotations'
import {
  drawPredictionChartCanvas,
  type PredictionChartCanvasFrame,
  resolvePredictionChartCanvasValuesAtX,
} from '@/components/PredictionChartCanvasRenderer'
import PredictionChartHeader from '@/components/PredictionChartHeader'
import PredictionChartTooltipOverlay from '@/components/PredictionChartTooltipOverlay'
import useDarkMode from '@/hooks/useDarkMode'
import usePredictionChartData from '@/hooks/usePredictionChartData'
import {
  calculateYAxisBounds,
  DEFAULT_X_AXIS_TICKS,
  DEFAULT_Y_AXIS_MAX,
  resolveTooltipDateLabelTop,
  snapTimestampToInterval,
  TOOLTIP_DATE_LABEL_GAP,
  TOOLTIP_DATE_LABEL_HEIGHT,
  TOOLTIP_LABEL_GAP,
  TOOLTIP_LABEL_HEIGHT,
  TOOLTIP_PANEL_LABEL_GAP,
  TOOLTIP_PANEL_LABEL_HEIGHT,
} from '@/lib/prediction-chart'
import { normalizeTicks, toDomainTimestamp } from '@/lib/prediction-chart-helpers'

const defaultMargin = { top: 10, right: 40, bottom: 30, left: 0 }
const FUTURE_LINE_COLOR_DARK = '#2C3F4F'
const FUTURE_LINE_COLOR_LIGHT = '#99A6B5'
const FUTURE_LINE_OPACITY_DARK = 0.55
const FUTURE_LINE_OPACITY_LIGHT = 0.35
const GRID_LINE_COLOR_DARK = '#51677A'
const GRID_LINE_COLOR_LIGHT = '#8F9EAD'
const GRID_LINE_OPACITY_DARK = 0.7
const GRID_LINE_OPACITY_LIGHT = 0.35
const MIN_Y_AXIS_TICKS = 3
const PREFERRED_MAX_Y_AXIS_TICKS = 5
const MAX_Y_AXIS_TICKS = 6
const MARKER_PULSE_DURATION = 2600
const INITIAL_REVEAL_DURATION = 1400
const INTERACTION_REVEAL_DURATION = 1100
const SURGE_DURATION = 760
const DATA_TRANSITION_DURATION = 420
const EMPTY_ANNOTATION_MARKERS: NonNullable<PredictionChartProps['annotationMarkers']> = []

interface CursorState {
  progress: number
}

interface ResolvedCursor {
  point: DataPoint
  left: number
}

interface EntryAnimationState {
  duration: number
  fromProgress: number
  muteUnrevealedSeries: boolean
  surgeAfterReveal: boolean
  startedAt: number | null
}

interface DataTransitionState {
  fromData: DataPoint[]
  toData: DataPoint[]
  startedAt: number | null
}

type DataTransitionSnapshot = Pick<DataTransitionState, 'fromData' | 'toData'>

interface TooltipEntry {
  key: string
  name: string
  color: string
  value: number
  initialTop: number
}

type PositionedTooltipEntry = TooltipEntry & { top: number }

function interpolateCursorPoint(data: DataPoint[], seriesKeys: string[], targetDate: Date) {
  if (!data.length) {
    return null
  }

  const targetTime = targetDate.getTime()
  const firstPoint = data[0]
  const lastPoint = data.at(-1)!
  const firstTime = firstPoint.date.getTime()
  const lastTime = lastPoint.date.getTime()

  if (targetTime <= firstTime) {
    return { ...firstPoint, date: targetDate }
  }

  if (targetTime >= lastTime) {
    return { ...lastPoint, date: targetDate }
  }

  let low = 0
  let high = data.length - 1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (data[middle].date.getTime() < targetTime) {
      low = middle + 1
    } else {
      high = middle - 1
    }
  }

  const previousPoint = data[Math.max(0, low - 1)]
  const nextPoint = data[Math.min(data.length - 1, low)]
  const previousTime = previousPoint.date.getTime()
  const nextTime = nextPoint.date.getTime()
  const ratio = nextTime > previousTime ? (targetTime - previousTime) / (nextTime - previousTime) : 0
  const point: DataPoint = { date: targetDate }

  seriesKeys.forEach((seriesKey) => {
    const previousValue = previousPoint[seriesKey]
    const nextValue = nextPoint[seriesKey]

    if (typeof previousValue === 'number' && typeof nextValue === 'number') {
      point[seriesKey] = previousValue + (nextValue - previousValue) * ratio
    } else if (typeof previousValue === 'number') {
      point[seriesKey] = previousValue
    } else if (typeof nextValue === 'number') {
      point[seriesKey] = nextValue
    }
  })

  return point
}

function easeOutExpo(progress: number) {
  return progress >= 1 ? 1 : 1 - 2 ** (-10 * progress)
}

function interpolateDataPoints(fromData: DataPoint[], toData: DataPoint[], seriesKeys: string[], progress: number) {
  if (progress >= 1 || fromData.length === 0) {
    return toData
  }

  return toData.map((toPoint) => {
    const fromPoint = interpolateCursorPoint(fromData, seriesKeys, toPoint.date)
    if (!fromPoint) {
      return toPoint
    }

    const point: DataPoint = { date: toPoint.date }
    seriesKeys.forEach((seriesKey) => {
      const fromValue = fromPoint[seriesKey]
      const toValue = toPoint[seriesKey]

      if (typeof fromValue === 'number' && typeof toValue === 'number') {
        point[seriesKey] = fromValue + (toValue - fromValue) * progress
      } else if (typeof toValue === 'number') {
        point[seriesKey] = toValue
      }
    })
    return point
  })
}

function canAnimateDataTransition(fromData: DataPoint[], toData: DataPoint[], seriesKeys: string[]) {
  if (fromData.length < 2 || fromData.length !== toData.length) {
    return false
  }

  return fromData.every((fromPoint, index) => {
    const toPoint = toData[index]
    if (!toPoint || fromPoint.date.getTime() !== toPoint.date.getTime()) {
      return false
    }

    return seriesKeys.every((seriesKey) => {
      const fromValue = fromPoint[seriesKey]
      const toValue = toPoint[seriesKey]
      const fromHasValue = typeof fromValue === 'number' && Number.isFinite(fromValue)
      const toHasValue = typeof toValue === 'number' && Number.isFinite(toValue)
      return fromHasValue === toHasValue
    })
  })
}

export function positionTooltipEntries(
  entries: TooltipEntry[],
  marginTop: number,
  innerHeight: number,
  labelHeight: number,
  labelGap: number,
  minimumTop = marginTop,
) {
  if (!entries.length) {
    return []
  }

  const maxTop = Math.max(marginTop, marginTop + innerHeight - labelHeight)
  const minTop = Math.min(Math.max(marginTop, minimumTop), maxTop)
  const requestedStep = labelHeight + labelGap
  const availableTopRange = Math.max(0, maxTop - minTop)
  const step =
    entries.length > 1 ? Math.min(requestedStep, availableTopRange / Math.max(1, entries.length - 1)) : requestedStep
  const sortedEntries = entries.slice().sort((left, right) => left.initialTop - right.initialTop)
  const positionedEntries = sortedEntries.reduce<PositionedTooltipEntry[]>((result, entry) => {
    const desiredTop = Math.max(minTop, Math.min(entry.initialTop, maxTop))
    const previousTop = result.at(-1)?.top
    const top = previousTop == null ? desiredTop : Math.max(desiredTop, previousTop + step)
    result.push({ ...entry, top })
    return result
  }, [])

  if (positionedEntries.at(-1)!.top <= maxTop) {
    return positionedEntries
  }

  const rebalancedEntries = positionedEntries.slice()
  rebalancedEntries[rebalancedEntries.length - 1].top = maxTop
  for (let index = rebalancedEntries.length - 2; index >= 0; index -= 1) {
    const nextTop = rebalancedEntries[index + 1].top
    rebalancedEntries[index].top = Math.max(minTop, Math.min(rebalancedEntries[index].top, nextTop - step))
  }

  return rebalancedEntries
}

export default function PredictionChart({
  data: providedData,
  series: providedSeries,
  locale = 'en-US',
  width = 800,
  height = 400,
  margin = defaultMargin,
  dataSignature,
  dataSyncMode = 'append',
  onCursorDataChange,
  cursorStepMs,
  xAxisTickCount = DEFAULT_X_AXIS_TICKS,
  xAxisTickValues,
  xAxisTickFormatter,
  xDomain,
  xAxisTickFontSize = 11,
  yAxisTickFontSize = 11,
  centerXAxisTickLabels = false,
  clipXAxisLabelsToPlot = false,
  xAxisLabelsRightClipRatio,
  xAxisLabelsRightInset = 0,
  alignYAxisLabelsToChartEdge = false,
  fadeYAxisEdges: _fadeYAxisEdges = false,
  neutralAxisColors = false,
  showXAxisTopRule = false,
  showXAxisTopRuleFullWidth = false,
  hideYAxisMinimumLabel = false,
  cursorGuideTop,
  cursorGuideColor = '#2C3F4F',
  autoscale = true,
  showXAxis = true,
  showYAxis = true,
  showHorizontalGrid = true,
  showVerticalGrid = false,
  gridLineStyle = 'dashed',
  gridLineOpacity: gridLineOpacityOverride,
  showAnnotations = true,
  annotationMarkers = EMPTY_ANNOTATION_MARKERS,
  leadingGapStart = null,
  legendContent,
  showLegend = true,
  yAxis,
  disableCursorSplit = false,
  disableResetAnimation: _disableResetAnimation = false,
  markerOuterRadius = 6,
  markerInnerRadius = 2.8,
  markerPulseStyle = 'filled',
  markerOffsetX = -12,
  lineEndOffsetX = -12,
  lineStrokeWidth = 1.75,
  lineCurve = 'monotoneX',
  plotClipPadding: _plotClipPadding,
  showAreaFill = false,
  areaFillTopOpacity = 0.16,
  areaFillBottomOpacity = 0,
  areaFillBottomOffset = 0,
  tooltipValueFormatter,
  tooltipDateFormatter,
  tooltipHeaderFontSize,
  tooltipDateFontSize,
  showTooltipSeriesLabels = true,
  tooltipLabelVariant = 'filled',
  clampCursorToDataExtent = false,
  tooltipHeader,
  watermark,
}: PredictionChartProps): ReactElement {
  const t = useExtracted()
  const series = useMemo(() => providedSeries ?? [], [providedSeries])
  const normalizedSignature = dataSignature ?? '__default__'
  const { data, isClient, lastDataUpdateTypeRef, previousDataRef } = usePredictionChartData(
    providedData,
    normalizedSignature,
    dataSyncMode,
  )
  const isDarkMode = useDarkMode()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const entryAnimationRef = useRef<EntryAnimationState | null>(null)
  const dataTransitionRef = useRef<DataTransitionState | null>(null)
  const cursorFrameRef = useRef<number | null>(null)
  const pendingCursorProgressRef = useRef<number | null>(null)
  const dataTransitionProgressRef = useRef<number | null>(null)
  const [dataTransitionSnapshot, setDataTransitionSnapshot] = useState<DataTransitionSnapshot | null>(null)
  const [dataTransitionProgress, setDataTransitionProgress] = useState<number | null>(null)
  const [cursor, setCursor] = useState<CursorState | null>(null)
  const annotationScopeKey = `${normalizedSignature}:${showAnnotations ? '1' : '0'}`
  const [annotationHoverState, setAnnotationHoverState] = useState<{
    scopeKey: string
    clusterId: string | null
  }>({ scopeKey: annotationScopeKey, clusterId: null })
  const hoveredAnnotationClusterId =
    annotationHoverState.scopeKey === annotationScopeKey ? annotationHoverState.clusterId : null
  const setHoveredAnnotationClusterId = useCallback(
    (nextClusterId: SetStateAction<string | null>) => {
      setAnnotationHoverState((current) => {
        const currentId = current.scopeKey === annotationScopeKey ? current.clusterId : null
        const nextId = typeof nextClusterId === 'function' ? nextClusterId(currentId) : nextClusterId
        if (current.scopeKey === annotationScopeKey && currentId === nextId) {
          return current
        }
        return { scopeKey: annotationScopeKey, clusterId: nextId }
      })
    },
    [annotationScopeKey],
  )

  const resolvedMargin = useMemo(
    () => ({
      top: margin.top,
      left: margin.left,
      right: showYAxis ? margin.right : Math.min(margin.right, 12),
      bottom: showXAxis ? margin.bottom : Math.min(margin.bottom, 12),
    }),
    [margin.bottom, margin.left, margin.right, margin.top, showXAxis, showYAxis],
  )
  const innerWidth = Math.max(1, width - resolvedMargin.left - resolvedMargin.right)
  const innerHeight = Math.max(1, height - resolvedMargin.top - resolvedMargin.bottom)
  const yAxisMinTicks = Math.max(MIN_Y_AXIS_TICKS, Math.min(PREFERRED_MAX_Y_AXIS_TICKS, Math.round(innerHeight / 56)))
  const defaultYAxis = useMemo(() => {
    if (!autoscale) {
      return { min: 0, max: DEFAULT_Y_AXIS_MAX, ticks: [0, 25, 50, 75, 100] }
    }
    return calculateYAxisBounds(data, series, yAxisMinTicks, MAX_Y_AXIS_TICKS)
  }, [autoscale, data, series, yAxisMinTicks])
  const yAxisMin = typeof yAxis?.min === 'number' && Number.isFinite(yAxis.min) ? yAxis.min : defaultYAxis.min
  const yAxisMax = typeof yAxis?.max === 'number' && Number.isFinite(yAxis.max) ? yAxis.max : defaultYAxis.max
  const yAxisTicks = yAxis?.ticks
  const resolvedYAxisTicks = useMemo(() => {
    if (!Array.isArray(yAxisTicks)) {
      return normalizeTicks(defaultYAxis.ticks)
    }
    if (yAxisTicks.length === 0) {
      return []
    }
    const normalizedTicks = normalizeTicks(yAxisTicks)
    return normalizedTicks.length > 0 ? normalizedTicks : defaultYAxis.ticks
  }, [defaultYAxis.ticks, yAxisTicks])

  const domainBounds = useMemo(() => {
    const explicitStart = toDomainTimestamp(xDomain?.start)
    const explicitEnd = toDomainTimestamp(xDomain?.end)
    const timestamps = data.map((point) => point.date.getTime()).filter(Number.isFinite)
    const dataStart = timestamps.length ? Math.min(...timestamps) : 0
    const dataEnd = timestamps.length ? Math.max(...timestamps) : dataStart + 1
    const leadingStart = leadingGapStart instanceof Date ? leadingGapStart.getTime() : Number.NaN
    const defaultStart = Number.isFinite(leadingStart) ? Math.min(dataStart, leadingStart) : dataStart
    const start = Number.isFinite(explicitStart) ? explicitStart : defaultStart
    const resolvedEnd = Number.isFinite(explicitEnd) ? explicitEnd : dataEnd
    return { start, end: Math.max(start + 1, resolvedEnd) }
  }, [data, leadingGapStart, xDomain?.end, xDomain?.start])

  const resolvedLineEndOffsetX = Number.isFinite(lineEndOffsetX) ? Math.min(0, lineEndOffsetX) : 0
  const cursorRangeEnd = Math.max(1, innerWidth + resolvedLineEndOffsetX)

  const resolveCursorAtProgress = useCallback(
    (progress: number, cursorData = data): ResolvedCursor | null => {
      if (!cursorData.length || !series.length) {
        return null
      }

      const clampedProgress = Math.max(0, Math.min(1, progress))
      const rawTimestamp = domainBounds.start + clampedProgress * (domainBounds.end - domainBounds.start)
      let targetTimestamp = rawTimestamp

      if (cursorStepMs && cursorStepMs > 0) {
        targetTimestamp = snapTimestampToInterval(rawTimestamp, cursorStepMs, domainBounds.start)
      }
      targetTimestamp = Math.max(domainBounds.start, Math.min(domainBounds.end, targetTimestamp))
      if (clampCursorToDataExtent) {
        const cursorDataBounds = {
          start: cursorData[0].date.getTime(),
          end: cursorData.at(-1)!.date.getTime(),
        }
        targetTimestamp = Math.max(cursorDataBounds.start, Math.min(cursorDataBounds.end, targetTimestamp))
      }

      const targetDate = new Date(targetTimestamp)
      const basePoint = interpolateCursorPoint(
        cursorData,
        series.map((seriesItem) => seriesItem.key),
        targetDate,
      )
      if (!basePoint) {
        return null
      }

      const timestampProgress =
        (targetTimestamp - domainBounds.start) / Math.max(1, domainBounds.end - domainBounds.start)
      const left = Math.max(0, Math.min(cursorRangeEnd, timestampProgress * cursorRangeEnd))
      const curveValues = resolvePredictionChartCanvasValuesAtX(
        {
          width,
          height,
          margin: resolvedMargin,
          data: cursorData,
          series,
          domainStart: domainBounds.start,
          domainEnd: domainBounds.end,
          yMin: yAxisMin,
          yMax: yAxisMax,
          lineCurve,
          lineEndOffsetX: resolvedLineEndOffsetX,
        },
        resolvedMargin.left + left,
      )

      return {
        point: { ...basePoint, ...curveValues },
        left,
      }
    },
    [
      clampCursorToDataExtent,
      cursorRangeEnd,
      cursorStepMs,
      data,
      domainBounds.end,
      domainBounds.start,
      height,
      lineCurve,
      resolvedLineEndOffsetX,
      resolvedMargin,
      series,
      width,
      yAxisMax,
      yAxisMin,
    ],
  )
  const resolvedCursor = useMemo(
    () => (cursor ? resolveCursorAtProgress(cursor.progress) : null),
    [cursor, resolveCursorAtProgress],
  )
  const transitionCursor = useMemo(() => {
    const dataTransition = dataTransitionSnapshot
    if (!resolvedCursor || !dataTransition || dataTransition.toData !== data) {
      return null
    }

    const renderData = interpolateDataPoints(
      dataTransition.fromData,
      dataTransition.toData,
      series.map((seriesItem) => seriesItem.key),
      easeOutExpo(dataTransitionProgress ?? 0),
    )
    return resolveCursorAtProgress(resolvedCursor.left / cursorRangeEnd, renderData)
  }, [
    cursorRangeEnd,
    data,
    dataTransitionProgress,
    dataTransitionSnapshot,
    resolveCursorAtProgress,
    resolvedCursor,
    series,
  ])
  const activeCursor = transitionCursor ?? resolvedCursor

  const cancelScheduledCursorUpdate = useCallback(() => {
    if (cursorFrameRef.current != null) {
      window.cancelAnimationFrame(cursorFrameRef.current)
      cursorFrameRef.current = null
    }
    pendingCursorProgressRef.current = null
  }, [])

  const scheduleCursorUpdate = useCallback(
    (progress: number) => {
      pendingCursorProgressRef.current = progress
      if (cursorFrameRef.current != null) {
        return
      }

      cursorFrameRef.current = window.requestAnimationFrame(() => {
        cursorFrameRef.current = null
        const nextProgress = pendingCursorProgressRef.current
        pendingCursorProgressRef.current = null
        if (nextProgress == null) {
          return
        }

        setCursor((current) => {
          if (current && Math.abs(current.progress - nextProgress) < 0.0001) {
            return current
          }
          return { progress: nextProgress }
        })
      })
    },
    [setCursor],
  )

  useLayoutEffect(
    function cleanupScheduledCursorUpdate() {
      return cancelScheduledCursorUpdate
    },
    [cancelScheduledCursorUpdate],
  )

  const resolvedXAxisTicks = useMemo(() => {
    const explicitTicks = xAxisTickValues
      ?.filter((tick) => {
        const timestamp = tick.getTime()
        return (
          Number.isFinite(timestamp) &&
          (clipXAxisLabelsToPlot || (timestamp >= domainBounds.start && timestamp <= domainBounds.end))
        )
      })
      .sort((left, right) => left.getTime() - right.getTime())

    if (explicitTicks && explicitTicks.length >= 2) {
      return explicitTicks
    }

    const count = Math.max(2, Math.floor(xAxisTickCount))
    return Array.from({ length: count }, (_, index) => {
      const progress = count === 1 ? 0 : index / (count - 1)
      return new Date(domainBounds.start + (domainBounds.end - domainBounds.start) * progress)
    })
  }, [clipXAxisLabelsToPlot, domainBounds.end, domainBounds.start, xAxisTickCount, xAxisTickValues])

  const totalDurationHours = (domainBounds.end - domainBounds.start) / 36e5
  const formatXAxisTick = useCallback(
    (date: Date) => {
      if (xAxisTickFormatter) {
        return xAxisTickFormatter(date)
      }
      if (totalDurationHours <= 48) {
        return date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
      }
      if (totalDurationHours <= 24 * 45) {
        return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
      }
      return date.toLocaleDateString(locale, { month: 'short' })
    },
    [locale, totalDurationHours, xAxisTickFormatter],
  )
  const formatYAxisTick = useCallback(
    (value: number) => (yAxis?.tickFormat ? yAxis.tickFormat(value) : `${value}%`),
    [yAxis],
  )

  const xScale = useCallback(
    (date: Date) => ((date.getTime() - domainBounds.start) / (domainBounds.end - domainBounds.start)) * innerWidth,
    [domainBounds.end, domainBounds.start, innerWidth],
  )
  const yScale = useCallback(
    (value: number) => innerHeight - ((value - yAxisMin) / Math.max(Number.EPSILON, yAxisMax - yAxisMin)) * innerHeight,
    [innerHeight, yAxisMax, yAxisMin],
  )
  const resolvedAnnotationClusters = useMemo(
    () =>
      !showAnnotations || !annotationMarkers.length
        ? []
        : clusterAnnotationMarkers(
            resolveAnnotationMarkers(annotationMarkers, xScale, yScale, innerWidth, innerHeight),
          ),
    [annotationMarkers, innerHeight, innerWidth, showAnnotations, xScale, yScale],
  )
  const hoveredAnnotationCluster = hoveredAnnotationClusterId
    ? (resolvedAnnotationClusters.find((cluster) => cluster.id === hoveredAnnotationClusterId) ?? null)
    : null
  const hoveredAnnotationTooltipPosition = hoveredAnnotationCluster
    ? {
        left: Math.max(16, Math.min(width - 16, resolvedMargin.left + hoveredAnnotationCluster.x)),
        top: Math.max(16, resolvedMargin.top + hoveredAnnotationCluster.y - 12),
      }
    : null

  const tooltipEntries = activeCursor
    ? series.reduce<TooltipEntry[]>((entries, seriesItem) => {
        const value = activeCursor.point[seriesItem.key]
        if (typeof value === 'number' && Number.isFinite(value)) {
          entries.push({
            key: seriesItem.key,
            name: seriesItem.name,
            color: seriesItem.color,
            value,
            initialTop:
              resolvedMargin.top +
              yScale(value) -
              (tooltipLabelVariant === 'panel' ? TOOLTIP_PANEL_LABEL_HEIGHT : TOOLTIP_LABEL_HEIGHT),
          })
        }
        return entries
      }, [])
    : []
  const positionedTooltipEntries = positionTooltipEntries(
    tooltipEntries,
    resolvedMargin.top,
    innerHeight,
    tooltipLabelVariant === 'panel' ? TOOLTIP_PANEL_LABEL_HEIGHT : TOOLTIP_LABEL_HEIGHT,
    tooltipLabelVariant === 'panel' ? TOOLTIP_PANEL_LABEL_GAP : TOOLTIP_LABEL_GAP,
    Math.max(
      resolvedMargin.top,
      resolveTooltipDateLabelTop(resolvedMargin.top, Boolean(tooltipHeader && tooltipEntries.length)) +
        TOOLTIP_DATE_LABEL_HEIGHT +
        TOOLTIP_DATE_LABEL_GAP,
    ),
  )

  const gridLineColor = neutralAxisColors
    ? isDarkMode
      ? '#4a4a4a'
      : '#d4d4d4'
    : isDarkMode
      ? GRID_LINE_COLOR_DARK
      : GRID_LINE_COLOR_LIGHT
  const defaultGridLineOpacity = isDarkMode ? GRID_LINE_OPACITY_DARK : GRID_LINE_OPACITY_LIGHT
  const resolvedGridLineOpacity =
    typeof gridLineOpacityOverride === 'number' && Number.isFinite(gridLineOpacityOverride)
      ? Math.max(0, Math.min(1, gridLineOpacityOverride))
      : defaultGridLineOpacity
  const axisLabelColor = neutralAxisColors ? '#7A8595' : gridLineColor
  const axisLabelOpacity = neutralAxisColors ? 1 : Math.min(1, defaultGridLineOpacity + 0.25)

  const createCanvasFrame = useCallback(
    (
      markerPulseProgress: number,
      revealProgress = 1,
      surgeProgress: number | null = null,
      muteUnrevealedSeries = false,
      renderData = data,
      renderCursor: ResolvedCursor | null = resolvedCursor,
    ): PredictionChartCanvasFrame => ({
      width,
      height,
      margin: resolvedMargin,
      data: renderData,
      series,
      domainStart: domainBounds.start,
      domainEnd: domainBounds.end,
      yMin: yAxisMin,
      yMax: yAxisMax,
      yTicks: resolvedYAxisTicks,
      xTicks: resolvedXAxisTicks,
      formatXTick: formatXAxisTick,
      formatYTick: formatYAxisTick,
      showXAxis,
      showYAxis,
      showHorizontalGrid,
      showVerticalGrid,
      showXAxisTopRule,
      showXAxisTopRuleFullWidth,
      hideYAxisMinimumLabel,
      alignYAxisLabelsToChartEdge,
      xAxisTickFontSize,
      yAxisTickFontSize,
      centerXAxisTickLabels,
      clipXAxisLabelsToPlot,
      xAxisLabelsRightClipRatio: xAxisLabelsRightClipRatio ?? null,
      xAxisLabelsRightInset,
      gridLineStyle,
      gridLineColor,
      gridLineOpacity: resolvedGridLineOpacity,
      axisLabelColor,
      axisLabelOpacity,
      lineCurve,
      lineStrokeWidth: Math.max(0.5, lineStrokeWidth),
      lineEndOffsetX: Number.isFinite(lineEndOffsetX) ? lineEndOffsetX : 0,
      leadingGapStartMs: leadingGapStart instanceof Date ? leadingGapStart.getTime() : Number.NaN,
      showAreaFill,
      areaFillTopOpacity: Math.max(0, Math.min(1, areaFillTopOpacity)),
      areaFillBottomOpacity: Math.max(0, Math.min(1, areaFillBottomOpacity)),
      areaFillBottomOffset: Math.max(0, Math.min(innerHeight, areaFillBottomOffset)),
      annotations: resolvedAnnotationClusters,
      markerOuterRadius,
      markerInnerRadius,
      markerPulseStyle,
      markerOffsetX,
      markerPulseProgress,
      revealProgress,
      muteUnrevealedSeries,
      surge:
        surgeProgress == null
          ? null
          : {
              color: isDarkMode ? 'rgba(255, 255, 255, 0.82)' : 'rgba(15, 23, 42, 0.55)',
              progress: surgeProgress,
            },
      cursor: renderCursor
        ? {
            x: renderCursor.left,
            values: series.reduce<Record<string, number>>((values, seriesItem) => {
              const value = renderCursor.point[seriesItem.key]
              if (typeof value === 'number' && Number.isFinite(value)) {
                values[seriesItem.key] = value
              }
              return values
            }, {}),
            guideTop: typeof cursorGuideTop === 'number' ? cursorGuideTop : -resolvedMargin.top,
            guideColor: cursorGuideColor,
          }
        : null,
      cursorSplit: disableCursorSplit
        ? null
        : {
            color: isDarkMode ? FUTURE_LINE_COLOR_DARK : FUTURE_LINE_COLOR_LIGHT,
            opacity: isDarkMode ? FUTURE_LINE_OPACITY_DARK : FUTURE_LINE_OPACITY_LIGHT,
          },
    }),
    [
      alignYAxisLabelsToChartEdge,
      areaFillBottomOffset,
      areaFillBottomOpacity,
      areaFillTopOpacity,
      axisLabelColor,
      axisLabelOpacity,
      centerXAxisTickLabels,
      clipXAxisLabelsToPlot,
      xAxisLabelsRightClipRatio,
      resolvedCursor,
      cursorGuideColor,
      cursorGuideTop,
      data,
      disableCursorSplit,
      domainBounds.end,
      domainBounds.start,
      formatXAxisTick,
      formatYAxisTick,
      gridLineColor,
      gridLineStyle,
      height,
      hideYAxisMinimumLabel,
      innerHeight,
      isDarkMode,
      leadingGapStart,
      lineCurve,
      lineEndOffsetX,
      lineStrokeWidth,
      markerInnerRadius,
      markerOffsetX,
      markerOuterRadius,
      markerPulseStyle,
      resolvedAnnotationClusters,
      resolvedGridLineOpacity,
      resolvedMargin,
      resolvedXAxisTicks,
      resolvedYAxisTicks,
      series,
      showAreaFill,
      showHorizontalGrid,
      showVerticalGrid,
      showXAxis,
      showXAxisTopRule,
      showXAxisTopRuleFullWidth,
      showYAxis,
      width,
      xAxisLabelsRightInset,
      xAxisTickFontSize,
      yAxisMax,
      yAxisMin,
      yAxisTickFontSize,
    ],
  )

  useLayoutEffect(
    function renderCanvasChart() {
      const canvas = canvasRef.current
      if (!canvas || !isClient) {
        return
      }

      const dataUpdateType = lastDataUpdateTypeRef.current
      const previousData = previousDataRef.current
      const shouldAnimateData =
        dataSyncMode === 'append' &&
        dataUpdateType === 'append' &&
        previousData != null &&
        previousData !== data &&
        canAnimateDataTransition(
          previousData,
          data,
          series.map((seriesItem) => seriesItem.key),
        )

      if (shouldAnimateData && dataTransitionRef.current?.toData !== data) {
        dataTransitionRef.current = { fromData: previousData, toData: data, startedAt: null }
        dataTransitionProgressRef.current = null
        setDataTransitionSnapshot({ fromData: previousData, toData: data })
        setDataTransitionProgress(null)
      } else if (dataTransitionRef.current?.toData !== data) {
        dataTransitionRef.current = null
        dataTransitionProgressRef.current = null
        setDataTransitionSnapshot(null)
        setDataTransitionProgress(null)
      }

      if (dataUpdateType === 'reset') {
        entryAnimationRef.current =
          _disableResetAnimation || data.length < 2 || series.length === 0
            ? null
            : {
                duration: INITIAL_REVEAL_DURATION,
                fromProgress: 0,
                muteUnrevealedSeries: false,
                startedAt: null,
                surgeAfterReveal: true,
              }
        lastDataUpdateTypeRef.current = 'none'
      }
      previousDataRef.current = data

      let frameId: number | null = null
      function draw(timestamp: number) {
        const entryAnimation = entryAnimationRef.current
        const dataTransition = dataTransitionRef.current
        let renderData = data
        let renderCursor = resolvedCursor
        let revealProgress = 1
        let surgeProgress: number | null = null
        let muteUnrevealedSeries = false

        if (dataTransition) {
          dataTransition.startedAt ??= timestamp
          const elapsed = Math.max(0, timestamp - dataTransition.startedAt)
          const transitionProgress = Math.min(1, elapsed / DATA_TRANSITION_DURATION)
          const easedProgress = easeOutExpo(transitionProgress)
          renderData = interpolateDataPoints(
            dataTransition.fromData,
            dataTransition.toData,
            series.map((seriesItem) => seriesItem.key),
            easedProgress,
          )

          dataTransitionProgressRef.current = transitionProgress
          if (resolvedCursor) {
            if (frameId !== null) {
              setDataTransitionProgress(transitionProgress)
            }
            renderCursor = resolveCursorAtProgress(resolvedCursor.left / cursorRangeEnd, renderData)
          }

          if (transitionProgress >= 1) {
            dataTransitionRef.current = null
            dataTransitionProgressRef.current = null
            setDataTransitionSnapshot(null)
            setDataTransitionProgress(null)
            renderData = dataTransition.toData
            renderCursor = resolvedCursor
          }
        }

        if (entryAnimation) {
          entryAnimation.startedAt ??= timestamp
          const elapsed = Math.max(0, timestamp - entryAnimation.startedAt)
          const revealLinearProgress = Math.min(1, elapsed / entryAnimation.duration)
          const easedProgress = 1 - (1 - revealLinearProgress) ** 3
          revealProgress = entryAnimation.fromProgress + (1 - entryAnimation.fromProgress) * easedProgress
          muteUnrevealedSeries = entryAnimation.muteUnrevealedSeries

          if (revealLinearProgress >= 1 && entryAnimation.surgeAfterReveal) {
            const resolvedSurgeProgress = Math.min(1, (elapsed - entryAnimation.duration) / SURGE_DURATION)
            surgeProgress = resolvedSurgeProgress
            if (resolvedSurgeProgress >= 1) {
              entryAnimationRef.current = null
              surgeProgress = null
            }
          } else if (revealLinearProgress >= 1) {
            entryAnimationRef.current = null
            muteUnrevealedSeries = false
          }
        }

        const pulseProgress = (timestamp % MARKER_PULSE_DURATION) / MARKER_PULSE_DURATION
        const didDraw = drawPredictionChartCanvas(
          canvas!,
          createCanvasFrame(
            pulseProgress,
            revealProgress,
            surgeProgress,
            muteUnrevealedSeries,
            renderData,
            renderCursor,
          ),
        )
        const shouldContinueAnimation =
          dataTransitionRef.current !== null || entryAnimationRef.current !== null || resolvedCursor === null
        if (didDraw && data.length > 0 && series.length > 0 && shouldContinueAnimation) {
          frameId = window.requestAnimationFrame(draw)
        }
      }
      draw(window.performance.now())

      return function stopCanvasAnimation() {
        if (frameId != null) {
          window.cancelAnimationFrame(frameId)
        }
      }
    },
    [
      _disableResetAnimation,
      createCanvasFrame,
      cursorRangeEnd,
      data,
      dataSyncMode,
      isClient,
      lastDataUpdateTypeRef,
      previousDataRef,
      resolveCursorAtProgress,
      resolvedCursor,
      series.length,
      series,
    ],
  )

  const emitCursorChange = useCallback(
    (point: DataPoint | null) => {
      if (!onCursorDataChange) {
        return
      }
      if (!point) {
        onCursorDataChange(null)
        return
      }

      const values = series.reduce<Record<string, number>>((result, seriesItem) => {
        const value = point[seriesItem.key]
        if (typeof value === 'number' && Number.isFinite(value)) {
          result[seriesItem.key] = value
        }
        return result
      }, {})
      onCursorDataChange({ date: point.date, values } satisfies PredictionChartCursorSnapshot)
    },
    [onCursorDataChange, series],
  )

  useLayoutEffect(
    function syncCursorWithLatestSeries() {
      if (activeCursor) {
        emitCursorChange(activeCursor.point)
      }
    },
    [activeCursor, emitCursorChange],
  )

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (!data.length || !series.length) {
        return
      }

      entryAnimationRef.current = null
      if (dataTransitionProgressRef.current !== null) {
        setDataTransitionProgress(dataTransitionProgressRef.current)
      }

      const rect = event.currentTarget.getBoundingClientRect()
      const renderedX = rect.width > 0 ? ((event.clientX - rect.left) / rect.width) * width : 0
      const renderedY = rect.height > 0 ? ((event.clientY - rect.top) / rect.height) * height : 0
      const localX = Math.max(0, Math.min(cursorRangeEnd, renderedX - resolvedMargin.left))
      const localY = renderedY - resolvedMargin.top
      const progress = localX / cursorRangeEnd
      scheduleCursorUpdate(progress)

      const nearestAnnotation = resolvedAnnotationClusters.find((cluster) => {
        const distance = Math.hypot(cluster.x - localX, cluster.y - localY)
        return distance <= Math.max(8, cluster.radius + 4)
      })
      setHoveredAnnotationClusterId(nearestAnnotation?.id ?? null)
    },
    [
      data,
      cursorRangeEnd,
      height,
      resolvedAnnotationClusters,
      resolvedMargin.left,
      resolvedMargin.top,
      scheduleCursorUpdate,
      series,
      setHoveredAnnotationClusterId,
      width,
    ],
  )

  const handlePointerEnd = useCallback(() => {
    const pendingProgress = pendingCursorProgressRef.current
    cancelScheduledCursorUpdate()
    const fromProgress =
      typeof pendingProgress === 'number'
        ? Math.max(0, Math.min(1, pendingProgress))
        : resolvedCursor
          ? Math.max(0, Math.min(1, resolvedCursor.left / cursorRangeEnd))
          : cursor?.progress
    if (typeof fromProgress === 'number' && fromProgress < 0.999) {
      entryAnimationRef.current = {
        duration: Math.max(400, (1 - fromProgress) * INTERACTION_REVEAL_DURATION),
        fromProgress,
        muteUnrevealedSeries: true,
        startedAt: null,
        surgeAfterReveal: false,
      }
    }
    setCursor(null)
    setDataTransitionProgress(null)
    setHoveredAnnotationClusterId(null)
    emitCursorChange(null)
  }, [
    cancelScheduledCursorUpdate,
    cursor?.progress,
    cursorRangeEnd,
    emitCursorChange,
    resolvedCursor,
    setCursor,
    setDataTransitionProgress,
    setHoveredAnnotationClusterId,
  ])

  const shouldRenderLegend = showLegend && Boolean(legendContent)
  const shouldRenderWatermark = Boolean(watermark && (watermark.iconSvg || watermark.iconImageUrl || watermark.label))

  return (
    <div className="flex w-full flex-col gap-3">
      <PredictionChartHeader
        shouldRenderLegend={shouldRenderLegend}
        legendContent={legendContent}
        shouldRenderWatermark={shouldRenderWatermark}
        watermark={watermark}
      />

      <div className="relative w-full">
        <canvas
          ref={canvasRef}
          className="block w-full touch-pan-y"
          style={{ height }}
          role="img"
          aria-label={t('Interactive prediction chart')}
          data-chart-renderer="canvas"
          onPointerDown={handlePointerMove}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onPointerLeave={handlePointerEnd}
        />

        <PredictionChartTooltipOverlay
          tooltipActive={Boolean(activeCursor)}
          tooltipData={activeCursor?.point ?? null}
          positionedTooltipEntries={positionedTooltipEntries}
          margin={resolvedMargin}
          innerWidth={innerWidth}
          clampedTooltipX={activeCursor?.left ?? innerWidth}
          locale={locale}
          valueFormatter={tooltipValueFormatter}
          dateFormatter={tooltipDateFormatter}
          headerFontSize={tooltipHeaderFontSize}
          dateFontSize={tooltipDateFontSize}
          showSeriesLabels={showTooltipSeriesLabels}
          labelVariant={tooltipLabelVariant}
          header={tooltipHeader}
        />

        {hoveredAnnotationCluster && hoveredAnnotationTooltipPosition && (
          <PredictionChartAnnotationTooltip
            cluster={hoveredAnnotationCluster}
            position={hoveredAnnotationTooltipPosition}
          />
        )}
      </div>
    </div>
  )
}
