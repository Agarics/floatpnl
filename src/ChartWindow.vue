<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window'
import ChartPanel from './ChartPanel.vue'
import type { ChartPayload } from './chartTypes'

const payload = ref<ChartPayload | null>(null)
const pageEl = ref<HTMLElement | null>(null)
const WIN_WIDTH = 560
let unlisten: (() => void) | null = null
let fitRaf = 0
let lastH = 0

function fit() {
  cancelAnimationFrame(fitRaf)
  fitRaf = requestAnimationFrame(async () => {
    const el = pageEl.value
    if (!el || !payload.value) return
    const h = Math.ceil(el.getBoundingClientRect().height) + 1
    if (Math.abs(h - lastH) < 1) return
    lastH = h
    try {
      await getCurrentWindow().setSize(new LogicalSize(WIN_WIDTH, h))
    } catch { lastH = 0 }
  })
}

watch(() => payload.value?.dark, dark => {
  document.documentElement.classList.toggle('dark', !!dark)
  document.documentElement.classList.toggle('is-panel-view', !!dark)
}, { immediate: true })

function onEnter() {
  emit('chart-hover', true).catch(() => {})
}

function onLeave() {
  emit('chart-hover', false).catch(() => {})
}

onMounted(async () => {
  try {
    unlisten = await listen<ChartPayload>('chart-payload', e => {
      const prevCode = payload.value?.code
      payload.value = e.payload
      if (e.payload.code !== prevCode) {
        nextTick(fit)
        window.setTimeout(fit, 80)
      }
    })
    // 通知主窗口已就绪，避免首次弹出时事件早于监听注册
    await emit('chart-ready')
  } catch { /* 忽略 */ }
  nextTick(fit)
})

onBeforeUnmount(() => {
  unlisten?.()
  cancelAnimationFrame(fitRaf)
})
</script>

<template>
  <div
    ref="pageEl"
    class="cw-page"
    @mouseenter="onEnter"
    @mouseleave="onLeave"
  >
    <ChartPanel v-if="payload" :payload="payload" @layout="fit" />
  </div>
</template>

<style scoped>
.cw-page {
  box-sizing: border-box;
  padding: 8px;
}
</style>
