<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { CandlestickChart, LineChart, ScatterChart } from 'echarts/charts'
import { AxisPointerComponent, DataZoomComponent, GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { formatPrice } from './calc'
import { buildDayMarkers, buildTradeMarkers, type ChartTrade, type DayTrade } from './chartMarkers'
import type { ChartPeriod, KlineBar, MinutePoint } from './quotes'

echarts.use([CandlestickChart, LineChart, ScatterChart, GridComponent, TooltipComponent, AxisPointerComponent, MarkLineComponent, DataZoomComponent, CanvasRenderer])

const props = defineProps<{
  mode: ChartPeriod
  points: MinutePoint[]
  bars: KlineBar[]
  prevClose: string
  hk: boolean
  dark?: boolean
  trades?: ChartTrade[]
  dayTrades?: DayTrade[]
}>()

const el = ref<HTMLDivElement | null>(null)
let chart: ReturnType<typeof echarts.init> | null = null
let ro: ResizeObserver | null = null

function palette(dark: boolean) {
  return dark
    ? {
        up: '#ff7b70', down: '#45d69a', flat: '#b4b8c4',
        axisLine: 'rgba(255, 255, 255, 0.16)', splitLine: 'rgba(255, 255, 255, 0.09)',
        label: '#9a9eb0', markLine: 'rgba(255, 255, 255, 0.28)', crosshair: 'rgba(255, 255, 255, 0.35)',
        tooltipBg: '#36363b', tooltipBorder: 'rgba(255, 255, 255, 0.14)', tooltipText: '#f0f1f4', tooltipLabel: '#a9adba',
        tooltipShadow: 'box-shadow: 0 12px 28px -8px rgba(0,0,0,.55); border-radius: 8px;',
        tradeBuy: '#ff7b70', tradeSell: '#45d69a', tradeT: '#f6c453', tradeText: '#1f1f23', tradeBorder: '#2f2f33', tradeDivider: 'rgba(255, 255, 255, 0.12)',
      }
    : {
        up: '#d92d20', down: '#079455', flat: '#667085',
        axisLine: '#e4e7ef', splitLine: '#eef0f6',
        label: '#9aa0b0', markLine: '#cfd5e2', crosshair: '#c2c8d6',
        tooltipBg: '#fff', tooltipBorder: '#ecedf3', tooltipText: '#1f2430', tooltipLabel: '#8a90a0',
        tooltipShadow: 'box-shadow: 0 8px 24px -10px rgba(31,41,55,.35); border-radius: 8px;',
        tradeBuy: '#d92d20', tradeSell: '#079455', tradeT: '#b45309', tradeText: '#fff', tradeBorder: '#fff', tradeDivider: '#eef0f6',
      }
}

type Palette = ReturnType<typeof palette>

function tint(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}

function fmtPct(n: number): string {
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`
}

function tooltipBase(p: Palette) {
  return {
    trigger: 'axis' as const,
    confine: true,
    transitionDuration: 0,
    backgroundColor: p.tooltipBg,
    borderColor: p.tooltipBorder,
    borderWidth: 1,
    padding: [6, 8] as [number, number],
    textStyle: { color: p.tooltipText, fontSize: 11 },
    extraCssText: p.tooltipShadow,
  }
}

function minuteOption() {
  const p = palette(!!props.dark)
  const pts = props.points
  const prices = pts.map(pt => Number(pt.price))
  const base = Number(props.prevClose) > 0 ? Number(props.prevClose) : (prices[0] ?? 0)
  const last = prices[prices.length - 1] ?? base
  const color = last === base ? p.flat : last > base ? p.up : p.down

  // 按完整交易日铺满横轴（A 股 09:30-11:30 / 13:00-15:00，港股 09:30-12:00 / 13:00-16:00）
  const lunchS = props.hk ? 12 * 60 : 11 * 60 + 30
  const close = props.hk ? 16 * 60 : 15 * 60
  const slots: { key: string; label: string }[] = []
  for (let m = 9 * 60 + 30; m <= lunchS; m++) slots.push({ key: `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`, label: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` })
  for (let m = 13 * 60; m <= close; m++) slots.push({ key: `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`, label: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` })
  const idx = new Map(slots.map((s, i) => [s.key, i]))
  // 当日买卖交易落在分时图上的标记点
  const markers = buildTradeMarkers(props.trades ?? [], props.hk, idx)
  const tradesBySlot = new Map<number, typeof markers>()
  for (const m of markers) {
    const arr = tradesBySlot.get(m.slot)
    if (arr) arr.push(m)
    else tradesBySlot.set(m.slot, [m])
  }
  const data: (number | null)[] = slots.map(() => null)
  const pointBySlot = new Map<number, MinutePoint>()
  pts.forEach((pt, i) => {
    const k = idx.get(pt.t)
    if (k === undefined) return
    data[k] = prices[i]
    pointBySlot.set(k, pt)
  })

  // 标记落在分时折线上（取该分钟价格），同一时间同一方向只标一次
  const dotMap = new Map<string, { time: string; slot: number; side: 'buy' | 'sell'; price: number }>()
  for (const m of markers) {
    const pt = pointBySlot.get(m.slot)
    const linePrice = pt ? Number(pt.price) : NaN
    const price = Number.isFinite(linePrice) && linePrice > 0 ? linePrice : m.price
    const key = `${m.slot}:${m.side}`
    if (!dotMap.has(key)) dotMap.set(key, { time: m.time, slot: m.slot, side: m.side, price })
  }
  const dots = [...dotMap.values()]
  const lineDots = [...new Map(dots.map(d => [d.slot, d])).values()]
  const buyDots = dots.filter(d => d.side === 'buy')
  const sellDots = dots.filter(d => d.side === 'sell')

  const dev = Math.max(
    ...prices.map(pt => Math.abs(pt - base)),
    ...dots.filter(d => !pointBySlot.has(d.slot)).map(d => Math.abs(d.price - base)),
    base * 0.001,
    0.0001,
  )
  const yMin = base - dev
  const yMax = base + dev
  const lunchIdx = slots.findIndex(s => s.key === `${String(Math.floor(lunchS / 60)).padStart(2, '0')}${String(lunchS % 60).padStart(2, '0')}`)
  const lastSlot = slots.length - 1
  const midLabel = props.hk ? '12:00/13:00' : '11:30/13:00'
  const closeLabel = props.hk ? '16:00' : '15:00'

  return {
    animation: false,
    grid: { left: 4, right: 46, top: 20, bottom: 20 },
    tooltip: {
      ...tooltipBase(p),
      formatter: (params: unknown) => {
        const arr = (Array.isArray(params) ? params : [params]) as { seriesName?: string; dataIndex?: number }[]
        const lineParam = arr.find(x => x.seriesName === '分时') ?? arr[0]
        const i = lineParam?.dataIndex ?? -1
        const pt = pointBySlot.get(i)
        if (!pt) return ''
        const price = Number(pt.price)
        const pct = base ? ((price - base) / base) * 100 : 0
        const c = price === base ? p.flat : price > base ? p.up : p.down
        const tradeList = tradesBySlot.get(i) ?? []
        const tradeHtml = tradeList.length
          ? `<div style="margin-top:3px;padding-top:3px;border-top:1px solid ${p.tradeDivider}">${tradeList.map(t => `<div style="display:flex;justify-content:space-between;gap:12px"><span>${t.side === 'buy' ? '买入' : '卖出'}</span><b style="color:${t.side === 'buy' ? p.tradeBuy : p.tradeSell}">${formatPrice(t.rawPrice)}</b></div>`).join('')}</div>`
          : ''
        return `<div style="min-width:96px"><div style="color:${p.tooltipLabel};margin-bottom:2px">${slots[i].label}</div><div style="display:flex;justify-content:space-between;gap:12px"><span>价格 <b>${formatPrice(pt.price)}</b></span><span style="color:${c};font-weight:700">${fmtPct(pct)}</span></div>${tradeHtml}</div>`
      },
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: slots.map(s => s.label),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: {
        color: p.label,
        fontSize: 9,
        interval: (i: number) => i === 0 || i === lunchIdx || i === lastSlot,
        formatter: (v: string, i: number) => (i === 0 ? '09:30' : i === lunchIdx ? midLabel : i === lastSlot ? closeLabel : v),
      },
    },
    yAxis: {
      type: 'value',
      position: 'right',
      min: yMin,
      max: yMax,
      interval: dev,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: p.splitLine, type: 'dashed' } },
      axisLabel: {
        color: p.label,
        fontSize: 9,
        formatter: (v: number) => `${v > base ? '+' : ''}${(((v - base) / base) * 100).toFixed(2)}%`,
      },
    },
    series: [
      {
        name: '分时',
        type: 'line',
        data,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { color, width: 1.8 },
        itemStyle: { color },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: tint(color, 0.22) }, { offset: 1, color: tint(color, 0.02) }]) },
        markLine: {
          silent: true,
          symbol: 'none',
          animation: false,
          data: [{ yAxis: base }],
          lineStyle: { color: p.markLine, type: 'dashed', width: 1 },
          label: { show: false },
        },
        emphasis: { disabled: true },
      },
      {
        // 折线上的小圆点：标出买卖发生的时间点（取该分钟价格）
        name: '时间点',
        type: 'scatter',
        symbol: 'circle',
        symbolSize: 6,
        z: 10,
        data: lineDots.map(d => ({
          value: [d.time, d.price],
          itemStyle: { color: d.side === 'buy' ? p.tradeBuy : p.tradeSell, borderColor: p.tradeBorder, borderWidth: 1 },
        })),
        emphasis: { scale: 1.5 },
      },
      {
        // 小圆圈 B / S 放在折线下方 / 上方，不遮挡折线
        name: '买点',
        type: 'scatter',
        symbol: 'circle',
        symbolSize: 13,
        symbolOffset: [0, 12],
        z: 11,
        data: buyDots.map(d => ({
          value: [d.time, d.price],
          itemStyle: { color: p.tradeBuy, borderColor: p.tradeBorder, borderWidth: 1.5 },
          label: { formatter: 'B' },
        })),
        label: {
          show: true,
          position: 'inside',
          align: 'center',
          verticalAlign: 'middle',
          offset: [0, 0],
          color: p.tradeText,
          fontSize: 8,
          fontWeight: 800,
        },
        emphasis: { scale: 1.25 },
      },
      {
        name: '卖点',
        type: 'scatter',
        symbol: 'circle',
        symbolSize: 13,
        symbolOffset: [0, -12],
        z: 11,
        data: sellDots.map(d => ({
          value: [d.time, d.price],
          itemStyle: { color: p.tradeSell, borderColor: p.tradeBorder, borderWidth: 1.5 },
          label: { formatter: 'S' },
        })),
        label: {
          show: true,
          position: 'inside',
          align: 'center',
          verticalAlign: 'middle',
          offset: [0, 0],
          color: p.tradeText,
          fontSize: 8,
          fontWeight: 800,
        },
        emphasis: { scale: 1.25 },
      },
    ],
  }
}

function klineOption() {
  const p = palette(!!props.dark)
  const bars = props.bars
  const dates = bars.map(b => b.date)
  const data = bars.map(b => [Number(b.open), Number(b.close), Number(b.low), Number(b.high)])
  const formatDate = (d: string) => (props.mode === 'year' ? d.slice(0, 4) : d.slice(5))
  // 默认展示区间：日线约 3 个月、周线约 1 年、年线约 10 年，可拖拽平移 / 滚轮缩放
  const visibleBars = props.mode === 'day' ? 60 : props.mode === 'week' ? 52 : 10
  const startIdx = Math.max(0, bars.length - visibleBars)
  const barByDate = new Map(bars.map(b => [b.date, b]))
  // 仅日线按天展示 B / S / T
  const dayMarkers = props.mode === 'day'
    ? buildDayMarkers(props.dayTrades ?? [], new Set(barByDate.keys()))
    : []
  const daySeries = (kind: 'B' | 'S' | 'T', color: string, offset: number) => ({
    name: kind === 'B' ? '买点' : kind === 'S' ? '卖点' : '做T',
    type: 'scatter',
    symbol: 'circle',
    symbolSize: 11,
    symbolOffset: [0, offset],
    z: 11,
    data: dayMarkers
      .filter(m => m.kind === kind)
      .map(m => {
        const b = barByDate.get(m.date)!
        return {
          value: [m.date, kind === 'B' ? Number(b.low) : Number(b.high)],
          itemStyle: { color, borderColor: p.tradeBorder, borderWidth: 1.5 },
          label: { formatter: kind },
        }
      }),
    label: {
      show: true,
      position: 'inside',
      align: 'center',
      verticalAlign: 'middle',
      offset: [0, 0],
      color: p.tradeText,
      fontSize: 7.5,
      fontWeight: 800,
    },
    emphasis: { scale: 1.25 },
  })
  return {
    animation: false,
    grid: { left: 4, right: 48, top: 20, bottom: 20 },
    dataZoom: bars.length > visibleBars ? [{
      type: 'inside',
      xAxisIndex: 0,
      startValue: startIdx,
      endValue: bars.length - 1,
      minValueSpan: 6,
      zoomOnMouseWheel: true,
      moveOnMouseMove: true,
      moveOnMouseWheel: false,
      filterMode: 'filter',
    }] : [],
    tooltip: {
      ...tooltipBase(p),
      axisPointer: { type: 'cross', lineStyle: { color: p.crosshair, type: 'dashed' }, crossStyle: { color: p.crosshair }, label: { show: false } },
      formatter: (params: unknown) => {
        const arr = (Array.isArray(params) ? params : [params]) as { seriesName?: string; dataIndex?: number }[]
        const ptParam = arr.find(x => x.seriesName === 'K线') ?? arr[0]
        const i = ptParam?.dataIndex ?? -1
        const b = bars[i]
        if (!b) return ''
        const prev = i > 0 ? Number(bars[i - 1].close) : Number(b.open)
        const pct = prev ? ((Number(b.close) - prev) / prev) * 100 : 0
        const c = pct === 0 ? p.flat : pct > 0 ? p.up : p.down
        return `<div style="min-width:116px"><div style="color:${p.tooltipLabel};margin-bottom:2px">${b.date}</div>` +
          `<div style="display:flex;justify-content:space-between;gap:12px"><span>开盘</span><b>${formatPrice(b.open)}</b></div>` +
          `<div style="display:flex;justify-content:space-between;gap:12px"><span>收盘</span><b>${formatPrice(b.close)}</b></div>` +
          `<div style="display:flex;justify-content:space-between;gap:12px"><span>高 / 低</span><b>${formatPrice(b.high)} / ${formatPrice(b.low)}</b></div>` +
          `<div style="display:flex;justify-content:space-between;gap:12px"><span>涨跌</span><b style="color:${c}">${fmtPct(pct)}</b></div></div>`
      },
    },
    xAxis: {
      type: 'category',
      data: dates,
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: {
        color: p.label,
        fontSize: 10,
        hideOverlap: true,
        formatter: (v: string) => formatDate(v),
      },
    },
    yAxis: {
      type: 'value',
      scale: true,
      position: 'right',
      splitNumber: 2,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: p.splitLine, type: 'dashed' } },
      axisLabel: { color: p.label, fontSize: 10, formatter: (v: number) => formatPrice(String(v)) },
    },
    series: [
      {
        name: 'K线',
        type: 'candlestick',
        data,
        barMaxWidth: props.mode === 'year' ? 16 : 7,
        itemStyle: { color: p.up, color0: p.down, borderColor: p.up, borderColor0: p.down },
      },
      ...(dayMarkers.length ? [
        daySeries('B', p.tradeBuy, 9),
        daySeries('S', p.tradeSell, -9),
        daySeries('T', p.tradeT, -9),
      ] : []),
    ],
  }
}

function render() {
  if (!el.value) return
  if (!chart) chart = echarts.init(el.value)
  chart.setOption((props.mode === 'min' ? minuteOption() : klineOption()) as never, true)
}

onMounted(() => {
  render()
  ro = new ResizeObserver(() => chart?.resize())
  if (el.value) ro.observe(el.value)
})

watch(() => [props.mode, props.points, props.bars, props.prevClose, props.dark, props.trades, props.dayTrades], render)

onBeforeUnmount(() => {
  ro?.disconnect()
  chart?.dispose()
  chart = null
})
</script>

<template>
  <div ref="el" class="stock-chart" />
</template>

<style scoped>
.stock-chart {
  width: 100%;
  height: 100%;
}
</style>
