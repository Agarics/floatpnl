<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import HistoryList from './HistoryList.vue'
import { parseHistoryList, type HistoryTrade } from './history'
import { initDb, readHistory, saveHistory } from './db'

const HISTORY_KEY = 'calc-tool-history-v1'
const items = ref<HistoryTrade[]>([])
const loading = ref(true)
const dbOk = ref(false)
let unlisten: (() => void) | null = null

function readLocal(): HistoryTrade[] {
  try {
    return parseHistoryList(JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'))
  } catch {
    return []
  }
}

async function reload() {
  if (dbOk.value) {
    try { items.value = await readHistory() } catch { /* 忽略 */ }
  } else {
    items.value = readLocal()
  }
}

async function persist() {
  if (dbOk.value) {
    try { await saveHistory(items.value) } catch { /* 忽略 */ }
  } else {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(items.value)) } catch { /* 忽略 */ }
  }
}

async function notifyMain() {
  if (!isTauri()) return
  try { await emit('history-changed', 'history') } catch { /* 忽略 */ }
}

async function removeItem(index: number) {
  items.value.splice(index, 1)
  await persist()
  await notifyMain()
}

async function clearAll() {
  items.value = []
  await persist()
  await notifyMain()
}

onMounted(async () => {
  try {
    const data = await initDb(() => ({ groups: [], history: readLocal() }))
    items.value = data.history
    dbOk.value = true
  } catch {
    items.value = readLocal()
  }
  loading.value = false
  if (isTauri()) {
    try {
      unlisten = await listen<string>('history-changed', async e => {
        if (e.payload === 'main') await reload()
      })
    } catch { /* 忽略 */ }
  }
})

onBeforeUnmount(() => { unlisten?.() })
</script>

<template>
  <div class="hw-page">
    <section class="hw-panel">
      <header class="hw-bar">
        <h1 class="hw-title">历史交易记录</h1>
        <span class="hw-count">{{ items.length }} 笔</span>
        <div class="hw-actions">
          <el-popconfirm v-if="items.length" title="确定清空全部历史记录？" confirm-button-text="清空" cancel-button-text="取消" @confirm="clearAll">
            <template #reference>
              <el-button text size="small" type="danger">清空历史</el-button>
            </template>
          </el-popconfirm>
        </div>
      </header>
      <div v-if="loading" class="history-empty">加载中…</div>
      <div v-else-if="!items.length" class="history-empty">暂无历史记录</div>
      <HistoryList v-else :items="items" @remove="removeItem" />
    </section>
  </div>
</template>

<style scoped>
.hw-page {
  box-sizing: border-box;
  height: 100vh;
  max-width: 680px;
  margin: 0 auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
}

.hw-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid #ecedf3;
  border-radius: 14px;
  padding: 10px 12px;
  box-shadow: 0 14px 34px -22px rgba(31, 41, 55, 0.25);
}

.hw-bar {
  flex: none;
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 8px;
}

.hw-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #1f2430;
}

.hw-count {
  font-size: 11.5px;
  color: #9aa0b0;
}

.hw-actions {
  margin-left: auto;
}

.hw-panel :deep(.history-list) {
  flex: 1;
  max-height: none;
  min-height: 0;
}

.history-empty {
  padding: 40px 0;
  text-align: center;
  color: #9aa0b0;
  font-size: 13px;
}
</style>
