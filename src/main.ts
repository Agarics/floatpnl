import { createApp } from 'vue'
import App from './App.vue'
import HistoryWindow from './HistoryWindow.vue'
import './style.css'

const isHistoryView = new URLSearchParams(location.search).get('view') === 'history'
if (isHistoryView) document.documentElement.classList.add('is-history')
createApp(isHistoryView ? HistoryWindow : App).mount('#app')
