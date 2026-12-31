<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import HistoryList from './HistoryList.vue'
import { parseHistoryList, type HistoryTrade } from './history'
import { initDb, readHistory, saveHistory } from './db'
import { onDragPointerDown } from './windowDrag'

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

async function closeWindow() {
  try { await getCurrentWindow().close() } catch { /* 忽略 */ }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') closeWindow()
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
  window.addEventListener('keydown', onKeydown)
  if (isTauri()) {
    try {
      unlisten = await listen<string>('history-changed', async e => {
        if (e.payload === 'main') await reload()
      })
      // 补读监听注册前可能错过的归档
      await reload()
    } catch { /* 忽略 */ }
  }
  window.addEventListener('focus', reload)
})

onBeforeUnmount(() => {
  unlisten?.()
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('focus', reload)
})
</script>

<template>
  <div class="hw-page" @pointerdown="onDragPointerDown">
    <section class="hw-panel">
      <header class="hw-bar" data-drag-region>
        <h1 class="hw-title" data-drag-region>历史交易记录</h1>
        <span class="hw-count" data-drag-region>{{ items.length }} 笔</span>
        <div class="hw-actions">
          <el-popconfirm v-if="items.length" title="确定清空全部历史记录？" confirm-button-text="清空" cancel-button-text="取消" @confirm="clearAll">
            <template #reference>
              <el-button text size="small" type="danger">清空历史</el-button>
            </template>
          </el-popconfirm>
          <el-tooltip content="关闭" placement="bottom-end" :show-after="200">
            <button type="button" class="hw-close" aria-label="关闭历史交易记录" @click="closeWindow">×</button>
          </el-tooltip>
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
  padding: 8px;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, #f7f8fc 0%, #eef1f8 100%);
  border-radius: 14px;
  overflow: hidden;
}

.hw-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid #ecedf3;
  border-radius: 12px;
  padding: 8px 12px 10px;
  box-shadow: 0 14px 34px -22px rgba(31, 41, 55, 0.25);
}

.hw-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  user-select: none;
  cursor: grab;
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
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: default;
}

.hw-close {
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #8a90a0;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.12s, background 0.12s;
}

.hw-close:hover {
  color: #b42318;
  background: #fee4e2;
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

/* 从状态栏面板打开时使用深色样式 */
:global(html.is-panel-view) .hw-page {
  background: transparent;
}

:global(html.is-panel-view) .hw-panel {
  background: linear-gradient(180deg, #414145 0%, #2f2f33 100%);
  border-color: rgba(255, 255, 255, 0.08);
  border-radius: 16px;
  box-shadow: 0 18px 40px -18px rgba(0, 0, 0, 0.65);
}

:global(html.is-panel-view) .hw-title {
  color: #f3f4f6;
}

:global(html.is-panel-view) .hw-count,
:global(html.is-panel-view) .hw-close,
:global(html.is-panel-view) .history-empty {
  color: #a9adba;
}

:global(html.is-panel-view) .hw-close:hover {
  color: #ff9a92;
  background: rgba(240, 68, 56, 0.22);
}
</style>
