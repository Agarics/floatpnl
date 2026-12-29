<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { CandlestickChart, LineChart } from 'echarts/charts'
import { AxisPointerComponent, GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { formatPrice } from './calc'
import type { ChartPeriod, KlineBar, MinutePoint } from './quotes'

echarts.use([CandlestickChart, LineChart, GridComponent, TooltipComponent, AxisPointerComponent, MarkLineComponent, CanvasRenderer])

const props = defineProps<{
  mode: ChartPeriod
  points: MinutePoint[]
  bars: KlineBar[]
  prevClose: string
  hk: boolean
}>()

const el = ref<HTMLDivElement | null>(null)
let chart: ReturnType<typeof echarts.init> | null = null
let ro: ResizeObserver | null = null

const UP = '#d92d20'
const DOWN = '#079455'
const FLAT = '#667085'

function tint(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}

function fmtPct(n: number): string {
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`
}

function tooltipBase() {
  return {
    trigger: 'axis' as const,
    confine: true,
    transitionDuration: 0,
    backgroundColor: '#fff',
    borderColor: '#ecedf3',
    borderWidth: 1,
    padding: [6, 8] as [number, number],
    textStyle: { color: '#1f2430', fontSize: 11 },
    extraCssText: 'box-shadow: 0 8px 24px -10px rgba(31,41,55,.35); border-radius: 8px;',
  }
}

function minuteOption() {
  const pts = props.points
  const prices = pts.map(p => Number(p.price))
  const base = Number(props.prevClose) > 0 ? Number(props.prevClose) : (prices[0] ?? 0)
  const last = prices[prices.length - 1] ?? base
  const color = last === base ? FLAT : last > base ? UP : DOWN
  const dev = Math.max(...prices.map(p => Math.abs(p - base)), base * 0.001, 0.0001)
  const yMin = base - dev
  const yMax = base + dev

  // 按完整交易日铺满横轴（A 股 09:30-11:30 / 13:00-15:00，港股 09:30-12:00 / 13:00-16:00）
  const lunchS = props.hk ? 12 * 60 : 11 * 60 + 30
  const close = props.hk ? 16 * 60 : 15 * 60
  const slots: { key: string; label: string }[] = []
  for (let m = 9 * 60 + 30; m <= lunchS; m++) slots.push({ key: `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`, label: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` })
  for (let m = 13 * 60; m <= close; m++) slots.push({ key: `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`, label: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` })
  const idx = new Map(slots.map((s, i) => [s.key, i]))
  const data: (number | null)[] = slots.map(() => null)
  const pointBySlot = new Map<number, MinutePoint>()
  pts.forEach((p, i) => {
    const k = idx.get(p.t)
    if (k === undefined) return
    data[k] = prices[i]
    pointBySlot.set(k, p)
  })
  const lunchIdx = slots.findIndex(s => s.key === `${String(Math.floor(lunchS / 60)).padStart(2, '0')}${String(lunchS % 60).padStart(2, '0')}`)
  const lastSlot = slots.length - 1
  const midLabel = props.hk ? '12:00/13:00' : '11:30/13:00'
  const closeLabel = props.hk ? '16:00' : '15:00'

  return {
    animation: false,
    grid: { left: 4, right: 46, top: 8, bottom: 18 },
    tooltip: {
      ...tooltipBase(),
      formatter: (params: unknown) => {
        const p = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number; value?: unknown }
        const i = p?.dataIndex ?? -1
        const pt = pointBySlot.get(i)
        if (!pt) return ''
        const price = Number(pt.price)
        const pct = base ? ((price - base) / base) * 100 : 0
        const c = price === base ? FLAT : price > base ? UP : DOWN
        return `<div style="min-width:96px"><div style="color:#8a90a0;margin-bottom:2px">${slots[i].label}</div><div style="display:flex;justify-content:space-between;gap:12px"><span>价格 <b>${formatPrice(pt.price)}</b></span><span style="color:${c};font-weight:700">${fmtPct(pct)}</span></div></div>`
      },
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: slots.map(s => s.label),
      axisLine: { lineStyle: { color: '#e4e7ef' } },
      axisTick: { show: false },
      axisLabel: {
        color: '#9aa0b0',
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
      splitLine: { lineStyle: { color: '#eef0f6', type: 'dashed' } },
      axisLabel: {
        color: '#9aa0b0',
        fontSize: 9,
        formatter: (v: number) => `${v > base ? '+' : ''}${(((v - base) / base) * 100).toFixed(2)}%`,
      },
    },
    series: [
      {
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
          lineStyle: { color: '#cfd5e2', type: 'dashed', width: 1 },
          label: { show: false },
        },
        emphasis: { disabled: true },
      },
    ],
  }
}

function klineOption() {
  const bars = props.bars
  const dates = bars.map(b => b.date)
  const data = bars.map(b => [Number(b.open), Number(b.close), Number(b.low), Number(b.high)])
  const formatDate = (d: string) => (props.mode === 'year' ? d.slice(0, 4) : d.slice(5))
  const labelStep = Math.max(1, Math.ceil(bars.length / 3))
  return {
    animation: false,
    grid: { left: 4, right: 48, top: 10, bottom: 18 },
    tooltip: {
      ...tooltipBase(),
      axisPointer: { type: 'cross', lineStyle: { color: '#c2c8d6', type: 'dashed' }, crossStyle: { color: '#c2c8d6' }, label: { show: false } },
      formatter: (params: unknown) => {
        const p = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number }
        const i = p?.dataIndex ?? -1
        const b = bars[i]
        if (!b) return ''
        const prev = i > 0 ? Number(bars[i - 1].close) : Number(b.open)
        const pct = prev ? ((Number(b.close) - prev) / prev) * 100 : 0
        const c = pct === 0 ? FLAT : pct > 0 ? UP : DOWN
        return `<div style="min-width:116px"><div style="color:#8a90a0;margin-bottom:2px">${b.date}</div>` +
          `<div style="display:flex;justify-content:space-between;gap:12px"><span>开盘</span><b>${formatPrice(b.open)}</b></div>` +
          `<div style="display:flex;justify-content:space-between;gap:12px"><span>收盘</span><b>${formatPrice(b.close)}</b></div>` +
          `<div style="display:flex;justify-content:space-between;gap:12px"><span>高 / 低</span><b>${formatPrice(b.high)} / ${formatPrice(b.low)}</b></div>` +
          `<div style="display:flex;justify-content:space-between;gap:12px"><span>涨跌</span><b style="color:${c}">${fmtPct(pct)}</b></div></div>`
      },
    },
    xAxis: {
      type: 'category',
      data: dates,
      axisLine: { lineStyle: { color: '#e4e7ef' } },
      axisTick: { show: false },
      axisLabel: {
        color: '#9aa0b0',
        fontSize: 9,
        interval: labelStep - 1,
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
      splitLine: { lineStyle: { color: '#eef0f6', type: 'dashed' } },
      axisLabel: { color: '#9aa0b0', fontSize: 9, formatter: (v: number) => formatPrice(String(v)) },
    },
    series: [
      {
        type: 'candlestick',
        data,
        barMaxWidth: props.mode === 'year' ? 16 : 7,
        itemStyle: { color: UP, color0: DOWN, borderColor: UP, borderColor0: DOWN },
      },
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

watch(() => [props.mode, props.points, props.bars, props.prevClose], render)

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
  height: 104px;
}
</style>
