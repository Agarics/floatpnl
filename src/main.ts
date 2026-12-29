import { createApp } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import 'element-plus/theme-chalk/dark/css-vars.css'
import App from './App.vue'
import ChartWindow from './ChartWindow.vue'
import HistoryWindow from './HistoryWindow.vue'
import './style.css'

const params = new URLSearchParams(location.search)
const label = isTauri() ? getCurrentWindow().label : ''
const isHistoryView = params.get('view') === 'history'
const isPanelView = !isHistoryView && label === 'panel'
const isChartView = !isHistoryView && label === 'chart'
const isDark = isPanelView || (isHistoryView && params.get('theme') === 'dark')
if (isHistoryView) document.documentElement.classList.add('is-history')
if (isChartView) document.documentElement.classList.add('is-chart-view')
if (isDark) document.documentElement.classList.add('dark', 'is-panel-view')
createApp(isHistoryView ? HistoryWindow : isChartView ? ChartWindow : App).mount('#app')
