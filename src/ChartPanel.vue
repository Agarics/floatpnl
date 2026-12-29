<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import StockChart from './StockChart.vue'
import { fetchIntraday, fetchKline, type ChartPeriod, type KlineBar, type MinutePoint } from './quotes'
import type { ChartPayload } from './chartTypes'

const props = defineProps<{ payload: ChartPayload }>()
const emit = defineEmits<{ layout: [] }>()

interface ChartEntry {
  state: 'loading' | 'ok' | 'error'
  at: number
  points: MinutePoint[]
  bars: KlineBar[]
}

const chartMode = ref<ChartPeriod>('min')
const chartModes: { label: string; value: ChartPeriod }[] = [
  { label: '分时', value: 'min' },
  { label: '日线', value: 'day' },
  { label: '周线', value: 'week' },
  { label: '年线', value: 'year' },
]
const charts = ref<Record<string, ChartEntry>>({})

const entryKey = (code: string, mode: ChartPeriod) => `${code}:${mode}`
const current = computed(() => charts.value[entryKey(props.payload.code, chartMode.value)])

async function loadChart(code: string, mode: ChartPeriod) {
  const key = entryKey(code, mode)
  const cur = charts.value[key]
  if (cur && cur.state === 'ok' && Date.now() - cur.at < 15000) return
  charts.value = { ...charts.value, [key]: { state: 'loading', at: cur?.at ?? 0, points: cur?.points ?? [], bars: cur?.bars ?? [] } }
  try {
    if (mode === 'min') {
      const points = await fetchIntraday(code)
      charts.value = { ...charts.value, [key]: { state: 'ok', at: Date.now(), points, bars: [] } }
    } else {
      const bars = await fetchKline(code, mode)
      charts.value = { ...charts.value, [key]: { state: 'ok', at: Date.now(), points: [], bars } }
    }
  } catch {
    charts.value = { ...charts.value, [key]: { state: 'error', at: 0, points: [], bars: [] } }
  }
}

watch(() => props.payload.code, code => {
  loadChart(code, chartMode.value)
  nextTick(() => emit('layout'))
}, { immediate: true })

watch(chartMode, mode => {
  loadChart(props.payload.code, mode)
  nextTick(() => emit('layout'))
})

onMounted(() => {
  nextTick(() => emit('layout'))
})
</script>

<template>
  <div class="chart-card" :class="{ dark: payload.dark }">
    <div class="intraday">
      <div class="intraday-head">
        <el-segmented v-model="chartMode" :options="chartModes" size="small" class="chart-tabs" />
        <span class="intraday-name">{{ payload.name || payload.raw.trim() || '—' }}</span>
        <span v-if="payload.codeText" class="intraday-code">{{ payload.codeText }}</span>
        <span class="intraday-price num">{{ payload.price }}</span>
        <span v-if="payload.dayText" class="intraday-pct num" :class="payload.dayTrend">{{ payload.dayText }}</span>
      </div>
      <div class="intraday-body" :class="{ kline: chartMode !== 'min' }">
        <StockChart
          v-if="chartMode === 'min' ? (current?.points.length ?? 0) : (current?.bars.length ?? 0)"
          :mode="chartMode"
          :points="current?.points ?? []"
          :bars="current?.bars ?? []"
          :prev-close="payload.prevClose"
          :hk="payload.hk"
          :dark="payload.dark"
          :trades="payload.trades"
          :day-trades="payload.dayTrades"
        />
        <div v-else-if="current?.state === 'error'" class="intraday-empty">数据获取失败</div>
        <div v-else-if="current?.state === 'ok'" class="intraday-empty">暂无数据</div>
        <div v-else class="intraday-empty">加载中…</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chart-card {
  padding: 6px 10px 5px;
  background: #fff;
  border: 1px solid #ecedf3;
  border-radius: 16px;
  box-shadow: 0 14px 34px -18px rgba(31, 41, 55, 0.35);
}

.intraday-head {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 2px;
  min-width: 0;
}

.intraday-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 700;
  color: #1f2430;
}

.intraday-code {
  flex: none;
  font-size: 10.5px;
  color: #9aa0b0;
}

.intraday-price {
  flex: none;
  margin-left: auto;
  font-size: 13px;
  font-weight: 700;
  color: #1f2430;
}

.intraday-pct {
  flex: none;
  font-size: 12px;
  font-weight: 700;
}

.chart-tabs {
  flex: none;
  margin-right: 2px;
  --el-segmented-item-selected-bg-color: var(--el-color-primary);
}

.intraday :deep(.chart-tabs .el-segmented__item-label) {
  font-size: 11px;
  padding: 0 5px;
}

.intraday-body {
  height: 126px;
}

.intraday-body.kline {
  height: 220px;
}

.intraday-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: #9aa0b0;
  font-size: 12px;
}

.num {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.up { color: #d92d20; }
.down { color: #079455; }
.flat { color: #667085; }

/* 暗色主题（桌面端状态栏面板） */
.chart-card.dark {
  background: linear-gradient(180deg, #414145 0%, #2f2f33 100%);
  border-color: rgba(255, 255, 255, 0.08);
  box-shadow: 0 18px 40px -18px rgba(0, 0, 0, 0.65);
}

.chart-card.dark .intraday-name,
.chart-card.dark .intraday-price {
  color: #f3f4f6;
}

.chart-card.dark .intraday-code,
.chart-card.dark .intraday-empty {
  color: #a9adba;
}

.chart-card.dark .up { color: #ff7b70; }
.chart-card.dark .down { color: #45d69a; }
.chart-card.dark .flat { color: #b4b8c4; }

.chart-card.dark .chart-tabs :deep(.el-segmented) {
  --el-segmented-bg-color: rgba(255, 255, 255, 0.1);
  --el-segmented-color: #c9ccd6;
  --el-segmented-item-selected-color: #fff;
  --el-segmented-item-hover-color: #fff;
  --el-segmented-item-hover-bg-color: rgba(255, 255, 255, 0.12);
}
</style>
