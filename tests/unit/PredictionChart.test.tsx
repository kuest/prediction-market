import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from 'bun:test'

import { buildHistoryWithLatestPointOverride } from '@/app/[locale]/(platform)/event/[slug]/_utils/EventChartUtils'
import PredictionChart, { positionTooltipEntries } from '@/components/PredictionChart'

const data = [
  { date: new Date('2026-01-01T00:00:00.000Z'), price: 45 },
  { date: new Date('2026-01-01T01:00:00.000Z'), price: 55 },
]

const series = [{ key: 'price', name: 'Price', color: '#F59E0B' }]

const canvasCalls = {
  arc: mock(),
  bezierCurveTo: mock(),
  clearRect: mock(),
  createLinearGradient: mock(() => ({ addColorStop: mock() })),
  fillText: mock(),
  lineTo: mock(),
  moveTo: mock(),
  rect: mock(),
}

function createCanvasContext(canvas: HTMLCanvasElement) {
  return {
    canvas,
    arc: canvasCalls.arc,
    beginPath: mock(),
    bezierCurveTo: canvasCalls.bezierCurveTo,
    clearRect: canvasCalls.clearRect,
    clip: mock(),
    closePath: mock(),
    createLinearGradient: canvasCalls.createLinearGradient,
    fill: mock(),
    fillText: canvasCalls.fillText,
    lineTo: canvasCalls.lineTo,
    moveTo: canvasCalls.moveTo,
    rect: canvasCalls.rect,
    restore: mock(),
    save: mock(),
    setLineDash: mock(),
    setTransform: mock(),
    stroke: mock(),
  } as unknown as CanvasRenderingContext2D
}

beforeEach(() => {
  Object.values(canvasCalls).forEach((mock) => mock.mockClear())
  spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(this: HTMLCanvasElement) {
    return createCanvasContext(this)
  })
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('predictionChart', () => {
  it('keeps stacked tooltip labels inside the plot footer when space is tight', () => {
    const positionedEntries = positionTooltipEntries(
      Array.from({ length: 5 }, (_, index) => ({
        key: `market-${index}`,
        name: `Market ${index}`,
        color: '#00ff00',
        value: index,
        initialTop: 80,
      })),
      10,
      70,
      24,
      4,
    )

    expect(positionedEntries).toHaveLength(5)
    expect(positionedEntries.every((entry) => entry.top >= 10 && entry.top + 24 <= 80)).toBe(true)
    expect(positionedEntries.at(-1)?.top).toBe(56)
  })

  it('keeps tooltip labels below the cursor date label', () => {
    const positionedEntries = positionTooltipEntries(
      [
        { key: 'market-0', name: 'Market 0', color: '#00ff00', value: 0, initialTop: 10 },
        { key: 'market-1', name: 'Market 1', color: '#00ff00', value: 1, initialTop: 30 },
        { key: 'market-2', name: 'Market 2', color: '#00ff00', value: 2, initialTop: 50 },
      ],
      10,
      70,
      24,
      4,
      30,
    )

    expect(positionedEntries.every((entry) => entry.top >= 30 && entry.top + 24 <= 80)).toBe(true)
  })

  it('packs labels forward when multiple values are clamped at the top', () => {
    const positionedEntries = positionTooltipEntries(
      Array.from({ length: 3 }, (_, index) => ({
        key: `market-${index}`,
        name: `Market ${index}`,
        color: '#00ff00',
        value: index,
        initialTop: 0,
      })),
      10,
      190,
      24,
      4,
    )

    expect(positionedEntries.map((entry) => entry.top)).toEqual([10, 38, 66])
  })

  it('rebalances the packed labels when the final position overflows the footer', () => {
    const positionedEntries = positionTooltipEntries(
      Array.from({ length: 5 }, (_, index) => ({
        key: `market-${index}`,
        name: `Market ${index}`,
        color: '#00ff00',
        value: index,
        initialTop: index < 4 ? 30 + index * 2 : 136,
      })),
      10,
      150,
      24,
      4,
    )

    expect(positionedEntries.map((entry) => entry.top)).toEqual([24, 52, 80, 108, 136])
  })

  it('draws a quote-only market on canvas without SVG chart layers', async () => {
    const start = new Date('2026-07-30T12:00:00.000Z')
    const end = new Date('2026-07-30T13:00:00.000Z')
    const quoteOnlyData = buildHistoryWithLatestPointOverride([], { price: 50 }, end.getTime(), start.getTime())
    const { container } = render(
      <PredictionChart
        data={quoteOnlyData}
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
        disableResetAnimation
      />,
    )

    await waitFor(() => {
      expect(canvasCalls.bezierCurveTo.mock.calls.length + canvasCalls.lineTo.mock.calls.length).toBeGreaterThan(0)
    })

    expect(container.querySelector('canvas[data-chart-renderer="canvas"]')).not.toBeNull()
    expect(container.querySelector('svg')).toBeNull()
  })

  it('honors explicit empty y-axis ticks', async () => {
    render(
      <PredictionChart data={data} series={series} width={400} height={220} showXAxis={false} yAxis={{ ticks: [] }} />,
    )

    await waitFor(() => {
      expect(canvasCalls.clearRect).toHaveBeenCalled()
    })

    expect(canvasCalls.fillText).not.toHaveBeenCalled()
  })

  it('dedupes repeated explicit y-axis ticks before drawing labels', async () => {
    render(
      <PredictionChart
        data={data}
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showHorizontalGrid={false}
        yAxis={{ ticks: [0, 50, 50, 100] }}
      />,
    )

    await waitFor(() => {
      expect(canvasCalls.fillText.mock.calls.length).toBeGreaterThanOrEqual(3)
    })

    expect(canvasCalls.fillText.mock.calls.slice(0, 3).map(([label]) => label)).toEqual(['0%', '50%', '100%'])
  })

  it('falls back to default ticks when explicit ticks normalize to empty', async () => {
    render(
      <PredictionChart
        data={data}
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showHorizontalGrid={false}
        yAxis={{ ticks: [Number.NaN, Number.POSITIVE_INFINITY] }}
      />,
    )

    await waitFor(() => {
      expect(canvasCalls.fillText.mock.calls.map(([label]) => label)).toContain('55%')
    })

    const labels = canvasCalls.fillText.mock.calls.map(([label]) => label)
    const firstDataLabelIndex = labels.indexOf('45%')
    expect(labels.slice(firstDataLabelIndex, firstDataLabelIndex + 3)).toEqual(['45%', '50%', '55%'])
  })

  it('reports interpolated cursor data from canvas pointer movement', async () => {
    const onCursorDataChange = mock()
    const { getByRole } = render(
      <PredictionChart
        data={data}
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        onCursorDataChange={onCursorDataChange}
      />,
    )
    const canvas = getByRole('img', { name: 'Interactive prediction chart' })
    spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      bottom: 220,
      height: 220,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    await waitFor(() => {
      expect(canvasCalls.clearRect).toHaveBeenCalled()
    })
    fireEvent.pointerMove(canvas, { clientX: 174, clientY: 100 })

    await waitFor(() => {
      expect(onCursorDataChange).toHaveBeenCalled()
    })
    const snapshot = onCursorDataChange.mock.calls.at(-1)?.[0]
    expect(snapshot.values.price).toBeCloseTo(50, 3)
    await waitFor(() => expect(canvasCalls.rect.mock.calls).toContainEqual([174, 6, 186, 206]))
  })

  it('places the normal-chart cursor on the rendered curve and restores color from that point', async () => {
    const onCursorDataChange = mock()
    const curvedData = [
      { date: data[0].date, price: 20 },
      { date: data[1].date, price: 80 },
    ]
    const { getByRole } = render(
      <PredictionChart
        data={curvedData}
        series={series}
        width={400}
        height={220}
        yAxis={{ min: 0, max: 100, ticks: [] }}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
        lineCurve="monotoneX"
        disableResetAnimation
        onCursorDataChange={onCursorDataChange}
      />,
    )
    const canvas = getByRole('img', { name: 'Interactive prediction chart' })
    spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      bottom: 220,
      height: 220,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    await waitFor(() => expect(canvasCalls.clearRect).toHaveBeenCalled())
    canvasCalls.arc.mockClear()
    fireEvent.pointerMove(canvas, { clientX: 94, clientY: 100 })

    await waitFor(() => {
      expect(onCursorDataChange.mock.calls.at(-1)?.[0]?.values.price).toBeCloseTo(35, 0)
      expect(canvasCalls.arc.mock.calls.at(-1)?.[0]).toBeCloseTo(94, 2)
      expect(canvasCalls.arc.mock.calls.at(-1)?.[1]).toBeCloseTo(138.7, 1)
    })

    canvasCalls.rect.mockClear()
    fireEvent.pointerLeave(canvas)
    await waitFor(() => {
      expect(
        canvasCalls.rect.mock.calls.some(
          ([left, top, width, height]) => left === 94 && top === 6 && width > 0 && height === 206,
        ),
      ).toBe(true)
    })
  })

  it('keeps a stationary live cursor attached to the latest series line', async () => {
    const onCursorDataChange = mock()
    function renderChart(nextData: typeof data, domain = { start: data[0].date, end: data[1].date }) {
      return (
        <PredictionChart
          data={nextData}
          series={series}
          dataSyncMode="replace"
          width={400}
          height={220}
          xDomain={domain}
          yAxis={{ min: 0, max: 100, ticks: [] }}
          showXAxis={false}
          showYAxis={false}
          showHorizontalGrid={false}
          disableResetAnimation
          onCursorDataChange={onCursorDataChange}
        />
      )
    }
    const { getByRole, rerender } = render(renderChart(data))
    const canvas = getByRole('img', { name: 'Interactive prediction chart' })
    spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      bottom: 220,
      height: 220,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    await waitFor(() => expect(canvasCalls.clearRect).toHaveBeenCalled())
    fireEvent.pointerMove(canvas, { clientX: 188, clientY: 100 })
    await waitFor(() => {
      expect(onCursorDataChange.mock.calls.at(-1)?.[0]?.values.price).toBeCloseTo(50, 3)
    })

    canvasCalls.arc.mockClear()
    const updatedData = [
      { date: data[0].date, price: 60 },
      { date: data[1].date, price: 80 },
      { date: new Date('2026-01-01T02:00:00.000Z'), price: 100 },
    ]
    rerender(
      renderChart(updatedData, {
        start: new Date('2026-01-01T00:30:00.000Z'),
        end: new Date('2026-01-01T01:30:00.000Z'),
      }),
    )

    await waitFor(() => {
      expect(onCursorDataChange.mock.calls.at(-1)?.[0]?.values.price).toBeCloseTo(80, 3)
    })
    await waitFor(() => {
      const latestCursorY = canvasCalls.arc.mock.calls.at(-1)?.[1]
      expect(latestCursorY).toBeCloseTo(49.6, 1)
    })
  })

  it('draws replace snapshots directly without an unsafe data transition', async () => {
    const animationFrames: FrameRequestCallback[] = []
    const onCursorDataChange = mock()
    spyOn(window.performance, 'now').mockReturnValue(1_000)
    spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      animationFrames.push(callback)
      return animationFrames.length
    })

    const { container, getByRole, rerender } = render(
      <PredictionChart
        data={data}
        dataSyncMode="replace"
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
        disableResetAnimation
        onCursorDataChange={onCursorDataChange}
      />,
    )
    const canvas = getByRole('img', { name: 'Interactive prediction chart' })
    spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      bottom: 220,
      height: 220,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    await waitFor(() => expect(canvasCalls.clearRect).toHaveBeenCalled())
    animationFrames.length = 0
    fireEvent.pointerMove(canvas, { clientX: 174, clientY: 100 })

    await waitFor(() => expect(animationFrames.length).toBeGreaterThan(0))
    act(() => animationFrames.at(-1)?.(1_000))
    await waitFor(() => expect(onCursorDataChange.mock.calls.at(-1)?.[0]?.values.price).toBeCloseTo(49.6, 1))
    animationFrames.length = 0

    rerender(
      <PredictionChart
        data={[
          { date: data[0].date, price: 60 },
          { date: data[1].date, price: 80 },
          { date: new Date('2026-01-01T02:00:00.000Z'), price: 100 },
        ]}
        dataSyncMode="replace"
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
        disableResetAnimation
        onCursorDataChange={onCursorDataChange}
      />,
    )

    expect(animationFrames).toHaveLength(0)
    await waitFor(() => {
      const latestValue = onCursorDataChange.mock.calls.at(-1)?.[0]?.values.price
      expect(latestValue).toBeGreaterThan(75)
      expect(latestValue).toBeLessThan(80)
    })
    const latestValue = onCursorDataChange.mock.calls.at(-1)?.[0]?.values.price
    expect(container.textContent).toContain(`Price${latestValue?.toFixed(0)}%`)
  })

  it('animates append updates when the data timeline remains compatible', async () => {
    const animationFrames: FrameRequestCallback[] = []
    spyOn(window.performance, 'now').mockReturnValue(1_000)
    spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      animationFrames.push(callback)
      return animationFrames.length
    })

    const { rerender } = render(
      <PredictionChart
        data={data}
        dataSyncMode="append"
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
        disableResetAnimation
      />,
    )

    await waitFor(() => expect(canvasCalls.clearRect).toHaveBeenCalled())
    animationFrames.length = 0

    rerender(
      <PredictionChart
        data={[
          { date: data[0].date, price: 45 },
          { date: data[1].date, price: 65 },
        ]}
        dataSyncMode="append"
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
        disableResetAnimation
      />,
    )

    await waitFor(() => expect(animationFrames.length).toBeGreaterThan(0))
  })

  it('uses the latest pending pointer position when starting the return animation', async () => {
    const animationFrames: FrameRequestCallback[] = []
    spyOn(window.performance, 'now').mockReturnValue(1_000)
    spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      animationFrames.push(callback)
      return animationFrames.length
    })

    const { getByRole } = render(
      <PredictionChart
        data={data}
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
      />,
    )
    const canvas = getByRole('img', { name: 'Interactive prediction chart' })
    spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      bottom: 220,
      height: 220,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    await waitFor(() => expect(animationFrames.length).toBeGreaterThan(0))
    canvasCalls.rect.mockClear()
    fireEvent.pointerMove(canvas, { clientX: 100, clientY: 100 })
    fireEvent.pointerMove(canvas, { clientX: 250, clientY: 100 })
    fireEvent.pointerUp(canvas)

    act(() => animationFrames[0]?.(1_000))
    const revealClip = canvasCalls.rect.mock.calls.find(
      ([left, top, , height]) => left === -4 && top === 6 && height === 206,
    )
    expect(revealClip?.[2]).toBeCloseTo(254, 3)
  })

  it('does not split the series color when cursor splitting is disabled', async () => {
    const { getByRole } = render(
      <PredictionChart data={data} series={series} width={400} height={220} showXAxis={false} disableCursorSplit />,
    )
    const canvas = getByRole('img', { name: 'Interactive prediction chart' })
    spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      bottom: 220,
      height: 220,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    await waitFor(() => expect(canvasCalls.clearRect).toHaveBeenCalled())
    canvasCalls.rect.mockClear()
    fireEvent.pointerMove(canvas, { clientX: 170, clientY: 100 })

    await waitFor(() => expect(canvasCalls.clearRect.mock.calls.length).toBeGreaterThan(1))
    expect(canvasCalls.rect.mock.calls).not.toContainEqual([170, 26, 170, 186])
  })

  it('keeps curved paths moving forward across uneven timestamps', async () => {
    const unevenData = [
      { date: new Date('2026-01-01T00:00:00.000Z'), price: 45 },
      { date: new Date('2026-01-01T00:59:59.000Z'), price: 55 },
      { date: new Date('2026-01-01T01:00:00.000Z'), price: 52 },
      { date: new Date('2026-01-01T02:00:00.000Z'), price: 54 },
    ]

    render(
      <PredictionChart
        data={unevenData}
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
        disableResetAnimation
      />,
    )

    await waitFor(() => {
      expect(canvasCalls.bezierCurveTo.mock.calls.length).toBeGreaterThanOrEqual(3)
    })

    let currentX = canvasCalls.moveTo.mock.calls[0]![0] as number
    canvasCalls.bezierCurveTo.mock.calls.slice(0, 3).forEach(([controlOneX, , controlTwoX, , endX]) => {
      expect(controlOneX).toBeGreaterThan(currentX)
      expect(controlTwoX).toBeGreaterThan(controlOneX)
      expect(endX).toBeGreaterThan(controlTwoX)
      currentX = endX
    })
  })

  it('aligns the live marker with the shifted line endpoint', async () => {
    render(
      <PredictionChart
        data={data}
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
        lineEndOffsetX={-34}
        markerOffsetX={-34}
        disableResetAnimation
      />,
    )

    await waitFor(() => {
      expect(canvasCalls.arc.mock.calls.length).toBeGreaterThanOrEqual(2)
    })

    const pulseCenterX = canvasCalls.arc.mock.calls[0]![0]
    const markerCenterX = canvasCalls.arc.mock.calls[1]![0]
    expect(pulseCenterX).toBe(markerCenterX)
  })

  it('reveals the chart before sweeping a highlight into the end marker', async () => {
    const animationFrames: FrameRequestCallback[] = []
    spyOn(window.performance, 'now').mockReturnValue(1_000)
    spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      animationFrames.push(callback)
      return animationFrames.length
    })

    render(
      <PredictionChart
        data={data}
        series={series}
        width={400}
        height={220}
        showXAxis={false}
        showYAxis={false}
        showHorizontalGrid={false}
      />,
    )

    await waitFor(() => expect(animationFrames.length).toBeGreaterThan(0))
    expect(canvasCalls.arc).not.toHaveBeenCalled()

    canvasCalls.rect.mockClear()
    act(() => animationFrames.shift()?.(1_700))
    const partialRevealClip = canvasCalls.rect.mock.calls.find(
      ([left, top, width, height]) => left === -4 && top === 6 && height === 206 && width > 8 && width < 380,
    )
    expect(partialRevealClip).toBeDefined()
    expect(canvasCalls.arc).not.toHaveBeenCalled()

    act(() => animationFrames.shift()?.(2_400))
    expect(canvasCalls.arc).toHaveBeenCalled()

    canvasCalls.createLinearGradient.mockClear()
    act(() => animationFrames.shift()?.(2_780))
    expect(canvasCalls.createLinearGradient).toHaveBeenCalled()
  })
})
