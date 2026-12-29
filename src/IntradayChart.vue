<script setup lang="ts">
import { computed, useId } from 'vue'
import type { MinutePoint } from './quotes'

const props = defineProps<{
  points: MinutePoint[]
  prevClose: string
  hk: boolean
}>()

const W = 300
const H = 124
const PL = 6
const PR = 40
const PT = 10
const PB = 20

function fracOf(t: string): number {
  const hh = Number(t.slice(0, 2))
  const mm = Number(t.slice(2))
  const mins = hh * 60 + mm
  const open = 9 * 60 + 30
  const lunchStart = props.hk ? 12 * 60 : 11 * 60 + 30
  const lunchEnd = 13 * 60
  const close = props.hk ? 16 * 60 : 15 * 60
  let elapsed: number
  if (mins <= lunchStart) elapsed = mins - open
  else if (mins < lunchEnd) elapsed = lunchStart - open
  else elapsed = (lunchStart - open) + (mins - lunchEnd)
  const total = (lunchStart - open) + (close - lunchEnd)
  return Math.min(1, Math.max(0, elapsed / total))
}

const model = computed(() => {
  const prices = props.points.map(p => Number(p.price))
  const first = prices[0] ?? 0
  const base = Number(props.prevClose) > 0 ? Number(props.prevClose) : first
  const last = prices[prices.length - 1] ?? base
  const up = last >= base
  const color = last === base ? '#667085' : up ? '#d92d20' : '#079455'
  // 以昨收为中心对称缩放（标准分时图）
  const dev = Math.max(...prices.map(p => Math.abs(p - base)), base * 0.001, 0.0001)
  const yMax = base + dev
  const yMin = base - dev
  const x0 = PL
  const x1 = W - PR
  const y0 = PT
  const y1 = H - PB
  const yOf = (p: number) => y0 + ((yMax - p) / (yMax - yMin)) * (y1 - y0)
  const coords = props.points.map(p => ({
    x: x0 + fracOf(p.t) * (x1 - x0),
    y: yOf(Number(p.price)),
  }))
  const line = coords.map((c, i) => `${i ? 'L' : 'M'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
  const lastPt = coords[coords.length - 1]
  const area = coords.length
    ? `${line} L${lastPt.x.toFixed(1)},${y1} L${coords[0].x.toFixed(1)},${y1} Z`
    : ''
  const baseY = yOf(base)
  const pct = (dev / base) * 100
  const lunchFrac = (props.hk ? 12 * 60 : 11 * 60 + 30) - (9 * 60 + 30)
  const total = (props.hk ? 150 : 120) + (props.hk ? 180 : 120)
  const midX = x0 + (lunchFrac / total) * (x1 - x0)
  return {
    color, line, area, lastPt, baseY,
    topLabel: `+${pct.toFixed(2)}%`,
    botLabel: `-${pct.toFixed(2)}%`,
    midX,
    midLabel: props.hk ? '12:00/13:00' : '11:30/13:00',
    closeLabel: props.hk ? '16:00' : '15:00',
    x0, x1, y0, y1,
  }
})

const gid = 'g' + useId().replace(/[^a-zA-Z0-9]/g, '')
</script>

<template>
  <svg class="chart" :viewBox="`0 0 ${W} ${H}`" role="img" aria-label="当日分时图">
    <defs>
      <linearGradient :id="gid" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" :stop-color="model.color" stop-opacity="0.22" />
        <stop offset="1" :stop-color="model.color" stop-opacity="0.02" />
      </linearGradient>
    </defs>
    <line :x1="model.x0" :x2="model.x1" :y1="model.baseY" :y2="model.baseY" stroke="#cfd5e2" stroke-width="1" stroke-dasharray="3 3" />
    <path v-if="model.area" :d="model.area" :fill="`url(#${gid})`" stroke="none" />
    <path v-if="model.line" :d="model.line" fill="none" :stroke="model.color" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" />
    <circle v-if="model.lastPt" :cx="model.lastPt.x" :cy="model.lastPt.y" r="2.6" :fill="model.color" stroke="#fff" stroke-width="1.2" />
    <text :x="model.x1 + 4" :y="model.y0 + 4" class="axis" text-anchor="start">{{ model.topLabel }}</text>
    <text :x="model.x1 + 4" :y="model.baseY + 3" class="axis" text-anchor="start">0.00%</text>
    <text :x="model.x1 + 4" :y="model.y1 + 2" class="axis" text-anchor="start">{{ model.botLabel }}</text>
    <text :x="model.x0" :y="H - 5" class="axis" text-anchor="start">09:30</text>
    <text :x="model.midX" :y="H - 5" class="axis" text-anchor="middle">{{ model.midLabel }}</text>
    <text :x="model.x1" :y="H - 5" class="axis" text-anchor="end">{{ model.closeLabel }}</text>
  </svg>
</template>

<style scoped>
.chart {
  display: block;
  width: 100%;
  height: auto;
}
.axis {
  font-size: 8px;
  fill: #9aa0b0;
  font-variant-numeric: tabular-nums;
}
</style>
