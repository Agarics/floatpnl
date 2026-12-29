<script setup lang="ts">
import { computed } from 'vue'
import Decimal from 'decimal.js'
import { calcTrade, formatPrice, formatSigned } from './calc'
import type { HistoryTrade } from './history'

const props = defineProps<{ items: HistoryTrade[] }>()
const emit = defineEmits<{ remove: [index: number] }>()

const groups = computed(() => {
  const map = new Map<string, { date: string; total: Decimal | null; cost: Decimal; items: { trade: HistoryTrade; result: ReturnType<typeof calcTrade> | null; index: number }[] }>()
  props.items.forEach((h, index) => {
    let g = map.get(h.date)
    if (!g) {
      g = { date: h.date, total: null, cost: new Decimal(0), items: [] }
      map.set(h.date, g)
    }
    const result = h.price ? calcTrade(h.basePrice, h.baseSide, h.price, h.qty, h.qtyMode) : null
    g.items.push({ trade: h, result, index })
    if (result?.kind === 'ok') {
      g.total = (g.total ?? new Decimal(0)).plus(result.amount)
      g.cost = g.cost.plus(result.cost)
    }
  })
  return [...map.values()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(g => ({ ...g, pct: g.total && !g.cost.isZero() ? g.total.div(g.cost).times(100) : null }))
})

const trendOf = (d: Decimal | null | undefined) => (!d ? '' : d.gt(0) ? 'up' : d.lt(0) ? 'down' : 'flat')
</script>

<template>
  <div class="history-list">
    <section v-for="hg in groups" :key="hg.date" class="history-day">
      <header class="history-day-head">
        <span class="history-date">{{ hg.date }}</span>
        <span class="history-total">
          合计
          <b class="num" :class="trendOf(hg.total)">{{ hg.total ? formatSigned(hg.total, 6) : '—' }}</b>
          <b v-if="hg.pct" class="num" :class="trendOf(hg.pct)">({{ formatSigned(hg.pct, 2, true) }}%)</b>
        </span>
      </header>
      <div v-for="it in hg.items" :key="it.index" class="history-item">
        <div class="history-top">
          <span class="history-time">{{ it.trade.time || '--:--' }}</span>
          <span class="history-name" :title="it.trade.name">{{ it.trade.name || it.trade.code }}</span>
          <span v-if="it.trade.name" class="history-code">{{ it.trade.code }}</span>
          <span class="history-pnl num" :class="trendOf(it.result?.kind === 'ok' ? it.result.amount : null)">
            {{ it.result?.kind === 'ok' ? formatSigned(it.result.amount, 6) : '—' }}
          </span>
          <span v-if="it.result?.kind === 'ok'" class="pill" :class="trendOf(it.result.amount)">
            {{ formatSigned(it.result.pct, 2, true) }}%
          </span>
          <el-tooltip content="删除这条记录" placement="top" :show-after="300">
            <button type="button" class="history-del" aria-label="删除这条历史记录" @click="emit('remove', it.index)">×</button>
          </el-tooltip>
        </div>
        <div class="history-meta">
          <span class="history-side" :class="it.trade.baseSide === 'buy' ? 'buy' : 'sell'">
            {{ it.trade.baseSide === 'buy' ? '买入' : '卖出' }} {{ it.trade.basePrice }}
          </span>
          <span>{{ it.trade.qtyMode === 'amount' ? '额' : '量' }} {{ it.trade.qty }}</span>
          <span v-if="it.trade.note" class="history-note">{{ it.trade.note }}</span>
          <span v-if="it.trade.price">归档价 {{ formatPrice(it.trade.price) }}</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.history-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 250px;
  overflow-y: auto;
  padding-right: 2px;
}

.history-day {
  border: 1px solid #f0f1f6;
  border-radius: 10px;
  padding: 7px 10px 4px;
}

.history-day-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 2px;
}

.history-date {
  font-size: 12.5px;
  font-weight: 700;
  color: #1f2430;
}

.history-total {
  font-size: 11.5px;
  color: #7b8194;
}

.history-item {
  padding: 6px 0;
  border-top: 1px solid #f5f6fa;
}

.history-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.history-time {
  flex: none;
  color: #9aa0b0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.history-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 700;
  color: #1f2430;
}

.history-code {
  flex: none;
  color: #9aa0b0;
  font-size: 11px;
}

.history-side {
  font-size: 11.5px;
  font-weight: 600;
}

.history-side.buy { color: #b42318; }
.history-side.sell { color: #067647; }

.history-pnl {
  flex: none;
  margin-left: auto;
  font-size: 12.5px;
  font-weight: 700;
}

.history-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 3px;
  font-size: 11px;
  color: #8a90a0;
}

.history-meta > span + span::before {
  content: '·';
  margin-right: 6px;
  color: #c2c8d6;
}

.history-note {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 110px;
}

.history-del {
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #c2c8d6;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.12s, background 0.12s;
}

.history-del:hover {
  color: #b42318;
  background: #fee4e2;
}

.num {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.up { color: #d92d20; }
.down { color: #079455; }
.flat { color: #667085; }

.pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  line-height: 1.4;
}

.pill.up { color: #b42318; background: #fee4e2; }
.pill.down { color: #067647; background: #d1fadf; }
.pill.flat { color: #475467; background: #f2f4f7; }

/* 从状态栏面板打开时使用深色样式 */
:global(html.is-panel-view) .history-day { border-color: rgba(255, 255, 255, 0.09); }
:global(html.is-panel-view) .history-date { color: #f3f4f6; }
:global(html.is-panel-view) .history-total { color: #a9adba; }
:global(html.is-panel-view) .history-item { border-top-color: rgba(255, 255, 255, 0.07); }
:global(html.is-panel-view) .history-time,
:global(html.is-panel-view) .history-code { color: #a9adba; }
:global(html.is-panel-view) .history-name { color: #f3f4f6; }
:global(html.is-panel-view) .history-side.buy { color: #ff9a92; }
:global(html.is-panel-view) .history-side.sell { color: #5ee0a8; }
:global(html.is-panel-view) .history-meta { color: #a9adba; }
:global(html.is-panel-view) .history-meta > span + span::before { color: #6f7480; }
:global(html.is-panel-view) .history-del { color: #8f93a0; }
:global(html.is-panel-view) .history-del:hover { color: #ff9a92; background: rgba(240, 68, 56, 0.22); }
:global(html.is-panel-view) .up { color: #ff7b70; }
:global(html.is-panel-view) .down { color: #45d69a; }
:global(html.is-panel-view) .flat { color: #b4b8c4; }
:global(html.is-panel-view) .pill.up { color: #ff9a92; background: rgba(240, 68, 56, 0.24); }
:global(html.is-panel-view) .pill.down { color: #5ee0a8; background: rgba(18, 183, 106, 0.22); }
:global(html.is-panel-view) .pill.flat { color: #c4c8d2; background: rgba(255, 255, 255, 0.1); }
</style>
