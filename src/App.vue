<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useDebounceFn, useDocumentVisibility, useIntervalFn, useResizeObserver } from '@vueuse/core'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { emit, emitTo, listen } from '@tauri-apps/api/event'
import { getCurrentWindow, LogicalPosition, LogicalSize } from '@tauri-apps/api/window'
import type { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import Decimal from 'decimal.js'
import { calcDayChange, calcTrade, convertQtyValue, formatDecimal, formatPrice, formatSigned, parseRecords, type QtyMode, type Side } from './calc'
import { fetchMarketOverview, fetchQuotes, isTradingTime, normalizeCode, searchStocks, type MarketOverview, type Quote, type StockHit } from './quotes'
import { onDragPointerDown } from './windowDrag'
import HistoryList from './HistoryList.vue'
import ChartPanel from './ChartPanel.vue'
import type { ChartPayload } from './chartTypes'
import { archiveOldTrades, localDate, parseHistoryList, shiftDate, type HistoryTrade } from './history'
import { initDb, readGroups, readHistory, saveGroups, saveHistory } from './db'
import { computeWindowFit } from './windowFit'
import { bumpNextId, type Group, type Trade } from './db/mapping'

type QuoteState = 'ok' | 'empty' | 'loading' | 'badcode' | 'notfound' | 'error'

interface TradeView {
  kind: 'ok' | 'badbase' | 'badqty' | 'noquote'
  diff: Decimal | null   // 每份差额 = 卖出价 − 买入价
  pct: Decimal | null    // 收益率 = 盈亏金额 ÷ 买入金额
  amount: Decimal | null // 盈亏金额 = 卖出金额 − 买入金额
  cost: Decimal | null   // 买入金额 = 买入价 × 买入数量
}

interface GroupView {
  qstate: QuoteState
  quote: Quote | null
  day: { diff: Decimal; pct: Decimal } | null // 今日涨跌（相对昨收）
  trades: TradeView[]
  subtotal: Decimal | null    // 累计盈亏金额
  subtotalPct: Decimal | null // 累计收益率 = 累计金额 ÷ Σ 买入金额
}

const KEY = 'calc-tool-trades-v2'
const OLD_KEY = 'calc-tool-trades-v1'
const KEY_V2 = 'calc-tool-holdings-v2'
const LEGACY_KEY = 'rise-fall-baseline-v1'
const LEGACY_CODES: Record<string, string> = { '半': '512480', '5G': '515050' }
const HISTORY_KEY = 'calc-tool-history-v1'
const today = ref(localDate())
const REFRESH_MS = 1000

let nextId = 1
const uid = () => nextId++

const asSide = (v: unknown, fallback: Side): Side => (v === 'buy' || v === 'sell' ? v : fallback)
const opposite = (s: Side): Side => (s === 'buy' ? 'sell' : 'buy')

function nowHHMM(): string {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function makeTrade(partial: Partial<Trade> = {}): Trade {
  return {
    id: uid(), date: localDate(), baseSide: 'buy', basePrice: '', qty: '1', qtyMode: 'qty',
    time: nowHHMM(), note: '',
    ...partial,
  }
}

const persist = (list: Group[]) => JSON.stringify(list.map(g => ({
  code: g.code,
  trades: g.trades.map(({ date, baseSide, basePrice, qty, qtyMode, time, note }) => ({
    date, baseSide, basePrice, qty, qtyMode, time, note,
  })),
})))

function defaultGroups(): Group[] {
  return [
    { id: uid(), code: '512480', trades: [makeTrade({ basePrice: '0.727' })] },
    { id: uid(), code: '515050', trades: [makeTrade({ basePrice: '0.574' })] },
  ]
}

// 旧数据（代码 + 基准方向/价格）按代码合并成组
function fromPairs(pairs: { code: string; baseSide: Side; basePrice: string }[]): Group[] {
  const map = new Map<string, Group>()
  for (const p of pairs) {
    const k = p.code.trim().toLowerCase()
    let g = map.get(k)
    if (!g) {
      g = { id: uid(), code: p.code, trades: [] }
      map.set(k, g)
    }
    g.trades.push(makeTrade({ date: shiftDate(-1), baseSide: p.baseSide, basePrice: p.basePrice }))
  }
  return [...map.values()]
}

function loadGroups(): Group[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const arr = JSON.parse(raw)
      if (Array.isArray(arr)) {
        return arr.map((g): Group => {
          const trades: Trade[] = Array.isArray(g.trades) ? g.trades.map((t: Record<string, unknown>): Trade => {
            return {
              id: uid(),
              // 旧版本没有日期字段：归到昨天，启动后自动归档
              date: typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date) ? t.date : shiftDate(-1),
              baseSide: asSide(t.baseSide, 'buy'),
              basePrice: String(t.basePrice ?? ''),
              qty: typeof t.qty === 'string' ? t.qty : '1',
              qtyMode: t.qtyMode === 'amount' ? 'amount' : 'qty',
              time: typeof t.time === 'string' ? t.time : '',
              note: String(t.note ?? ''),
            }
          }) : []
          return { id: uid(), code: String(g.code ?? ''), trades }
        })
      }
    }
  } catch { /* 数据损坏则继续尝试旧格式 */ }
  try {
    const rawOld = localStorage.getItem(OLD_KEY)
    if (rawOld) {
      const arr = JSON.parse(rawOld)
      if (Array.isArray(arr) && arr.length) {
        const migrated = fromPairs(arr.map(r => ({
          code: String(r.code ?? ''), baseSide: asSide(r.baseSide, 'buy'),
          basePrice: String(r.basePrice ?? ''),
        })))
        return migrated
      }
    }
  } catch { /* 忽略并继续 */ }
  try {
    const raw2 = localStorage.getItem(KEY_V2)
    if (raw2) {
      const arr = JSON.parse(raw2)
      if (Array.isArray(arr) && arr.length) {
        const migrated = fromPairs(arr.map(r => ({
          code: String(r.code ?? ''), baseSide: 'buy' as Side,
          basePrice: String(r.buyValue ?? ''),
        })))
        return migrated
      }
    }
  } catch { /* 忽略并继续 */ }
  try {
    const legacy = localStorage.getItem(LEGACY_KEY)
    if (legacy) {
      const records = parseRecords(legacy)
      if (records.length) {
        const migrated = fromPairs(records.map(r => ({
          code: LEGACY_CODES[r.name] ?? r.name, baseSide: 'buy' as Side, basePrice: r.value,
        })))
        return migrated
      }
    }
  } catch { /* 忽略 localStorage 不可用 */ }
  return defaultGroups()
}

const groups = ref<Group[]>([])
const storageReady = ref(false)
let dbOk = false

function loadHistory(): HistoryTrade[] {
  try {
    return parseHistoryList(JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'))
  } catch {
    return []
  }
}

const history = ref<HistoryTrade[]>([])

// 浮窗 / 状态栏面板两个窗口共享同一份数据：保存后通知另一窗口重读
const windowLabel = isTauri() ? getCurrentWindow().label : ''
let syncing = false
let syncBusy = false
let localRev = 0
let syncTimer = 0
function notifyDataChanged() {
  if (!isTauri() || syncing) return
  clearTimeout(syncTimer)
  syncTimer = window.setTimeout(() => {
    emit('data-changed', windowLabel).catch(() => {})
  }, 120)
}

watch(groups, v => {
  if (!storageReady.value || syncing) return
  localRev++
  // 先落库再通知另一窗口重读，避免对端读到保存前的旧数据
  if (dbOk) saveGroups(v).then(notifyDataChanged).catch(() => {})
  else {
    try { localStorage.setItem(KEY, persist(v)) } catch { /* 隐私模式等场景下忽略 */ }
    notifyDataChanged()
  }
}, { deep: true })
watch(history, v => {
  if (!storageReady.value || syncing) return
  localRev++
  if (dbOk) saveHistory(v).then(notifyDataChanged).catch(() => {})
  else {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(v)) } catch { /* 忽略 */ }
    notifyDataChanged()
  }
}, { deep: true })

// 另一窗口保存后重读数据库；窗口重新获得焦点时也调用，补齐隐藏期间错过的通知
async function syncFromDb() {
  if (!storageReady.value || syncBusy) return
  syncBusy = true
  try {
    const rev = localRev
    if (dbOk) {
      const [g, h] = await Promise.all([readGroups(), readHistory()])
      if (localRev !== rev) return // 读取期间本地有改动，以本地为准（本地保存会通知对端）
      syncing = true
      try {
        groups.value = g
        history.value = h
        nextId = bumpNextId(nextId, groups.value)
        await nextTick()
      } finally {
        syncing = false
      }
    } else {
      syncing = true
      try {
        groups.value = loadGroups()
        history.value = loadHistory()
        nextId = bumpNextId(nextId, groups.value)
        await nextTick()
      } finally {
        syncing = false
      }
    }
  } catch { /* 忽略 */ } finally {
    syncBusy = false
  }
  refreshQuotes()
}

onMounted(async () => {
  try {
    const data = await initDb(() => ({ groups: loadGroups(), history: loadHistory() }))
    groups.value = data.groups
    history.value = data.history
    dbOk = true
  } catch (e) {
    console.error('本地数据库初始化失败，回退到 localStorage', e)
    groups.value = loadGroups()
    history.value = loadHistory()
  }
  nextId = bumpNextId(nextId, groups.value)
  // 先让赋值触发的 watcher 以 storageReady=false 跑完，避免启动时整库重写
  await nextTick()
  storageReady.value = true
  if (!watching.value.length) archiveOld()
})

// 主页面只展示当天的交易
const todayTrades = (g: Group) => g.trades.filter(t => t.date === today.value)

// ---- 实时行情 ----
const quotes = ref<Record<string, Quote>>({})
const loadState = ref<'idle' | 'loading' | 'ok' | 'error'>('idle')
// 只有手动刷新才显示按钮 loading，后台静默刷新不切换状态，避免每次刷新界面闪动
const manualLoading = ref(false)

const codesKey = computed(() => [...new Set(
  groups.value.map(g => normalizeCode(g.code)).filter((c): c is string => c !== null),
)].sort().join(','))
const watching = computed(() => (codesKey.value ? codesKey.value.split(',') : []))
const autoOn = ref(isTradingTime(watching.value))

let reqSeq = 0

// 沪深两市概览：当日成交额、较上一交易日同一时间差、涨跌家数
const market = ref<MarketOverview | null>(null)
let marketSeq = 0
async function refreshMarket() {
  const seq = ++marketSeq
  try {
    const m = await fetchMarketOverview()
    if (seq === marketSeq) market.value = m
  } catch { /* 概览失败不影响行情 */ }
}
const marketYi = computed(() => (market.value ? new Decimal(market.value.amount).div(1e8) : null))
const marketDiff = computed(() => {
  const m = market.value
  return m?.prevAmount ? new Decimal(m.amount).minus(m.prevAmount).div(1e8) : null
})

async function refreshQuotes() {
  const codes = watching.value
  const seq = ++reqSeq
  const marketReq = refreshMarket()
  if (!codes.length) {
    quotes.value = {}
    loadState.value = 'idle'
    await marketReq
    return
  }
  if (loadState.value !== 'ok') loadState.value = 'loading'
  try {
    const q = await fetchQuotes(codes)
    if (seq !== reqSeq) return
    quotes.value = q
    loadState.value = 'ok'
  } catch {
    if (seq !== reqSeq) return
    loadState.value = 'error'
  }
  await marketReq
}

async function manualRefresh() {
  autoOn.value = isTradingTime(watching.value)
  manualLoading.value = true
  try {
    await refreshQuotes()
  } finally {
    manualLoading.value = false
  }
}

// 代码改动防抖后再拉行情（非交易时段也拉一次，保证新代码有简称与收盘价）
const debouncedRefresh = useDebounceFn(refreshQuotes, 450)
watch(codesKey, () => {
  autoOn.value = isTradingTime(watching.value)
  if (codesKey.value) loadState.value = 'loading'
  debouncedRefresh()
})

// 行情首次返回（或失败）后再归档旧交易，便于用昨收/最新价做历史快照
watch(loadState, s => {
  if (s === 'ok' || s === 'error') archiveOld()
})

// 首屏拉一次；之后仅交易时段且页面可见时每 1 秒轮询；组件卸载后 useIntervalFn 自动清理
refreshQuotes()
const visibility = useDocumentVisibility()
watch(visibility, v => {
  if (v !== 'visible') return
  now.value = new Date()
  autoOn.value = isTradingTime(watching.value)
  if (autoOn.value) refreshQuotes()
})
useIntervalFn(() => {
  now.value = new Date()
  if (visibility.value !== 'visible') return
  // 跨天：切换今日并归档旧交易
  const d = localDate()
  if (d !== today.value) {
    today.value = d
    archiveOld()
  }
  autoOn.value = isTradingTime(watching.value)
  if (autoOn.value) refreshQuotes()
}, REFRESH_MS, { immediate: true })

// 顶部展示本机当前时间（每秒走字）
const now = ref(new Date())
const clock = computed(() => {
  const d = now.value
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
})

const HINTS: Record<QuoteState, string> = {
  ok: '', empty: '', loading: '加载中…', badcode: '代码格式不正确', notfound: '未找到该代码', error: '行情获取失败',
}

function resolveQuote(code: string): { qstate: QuoteState; quote: Quote | null } {
  if (code.trim() === '') return { qstate: 'empty', quote: null }
  const norm = normalizeCode(code)
  if (!norm) return { qstate: 'badcode', quote: null }
  const q = quotes.value[norm]
  if (!q) {
    const s: QuoteState = loadState.value === 'error' ? 'error' : loadState.value === 'ok' ? 'notfound' : 'loading'
    return { qstate: s, quote: null }
  }
  return { qstate: 'ok', quote: q }
}

function tradeView(t: Trade, qstate: QuoteState, quote: Quote | null): TradeView {
  const empty = { diff: null, pct: null, amount: null, cost: null }
  if (qstate !== 'ok' || !quote) return { kind: 'noquote', ...empty }
  const r = calcTrade(t.basePrice, t.baseSide, quote.price, t.qty, t.qtyMode)
  return r.kind === 'ok' ? { kind: 'ok', diff: r.diff, pct: r.pct, amount: r.amount, cost: r.cost } : { kind: r.kind, ...empty }
}

const groupViews = computed<GroupView[]>(() => groups.value.map(g => {
  const { qstate, quote } = resolveQuote(g.code)
  const day = quote?.prevClose ? calcDayChange(quote.price, quote.prevClose) : null
  const visible = todayTrades(g)
  const tv = visible.map(t => tradeView(t, qstate, quote))
  const ok = tv.map((v, i) => ({ v, t: visible[i] })).filter(x => x.v.kind === 'ok')
  // 累计盈亏金额 = Σ(卖出金额 − 买入金额)
  const subtotal = ok.length ? ok.reduce((sum, x) => sum.plus(x.v.amount!), new Decimal(0)) : null
  // 累计收益率 = 累计金额 ÷ Σ 买入金额
  const costSum = ok.reduce((sum, x) => sum.plus(x.v.cost!), new Decimal(0))
  const subtotalPct = subtotal && !costSum.isZero() ? subtotal.div(costSum).times(100) : null
  return { qstate, quote, day, trades: tv, subtotal, subtotalPct }
}))

// 全局合计按币种分开（A 股/ETF 人民币，港股港币，不直接相加）
const totals = computed<{ cur: 'CNY' | 'HKD'; sum: Decimal }[]>(() => {
  const buckets: Record<'CNY' | 'HKD', { sum: Decimal; any: boolean }> = {
    CNY: { sum: new Decimal(0), any: false },
    HKD: { sum: new Decimal(0), any: false },
  }
  groups.value.forEach((g, gi) => {
    const cur: 'CNY' | 'HKD' = normalizeCode(g.code)?.startsWith('hk') ? 'HKD' : 'CNY'
    for (const tv of groupViews.value[gi]?.trades ?? []) {
      if (tv.kind !== 'ok') continue
      buckets[cur].sum = buckets[cur].sum.plus(tv.amount!)
      buckets[cur].any = true
    }
  })
  return (['CNY', 'HKD'] as const).filter(c => buckets[c].any).map(c => ({ cur: c, sum: buckets[c].sum }))
})

const tradeCount = computed(() => groups.value.reduce((n, g) => n + todayTrades(g).length, 0))

// 把早于今天的交易移入历史（分组代码保留；历史记录保存归档时的参考价）
function archiveOld() {
  const res = archiveOldTrades(
    groups.value,
    today.value,
    code => { const n = normalizeCode(code); return n ? quotes.value[n] : undefined },
    code => { const n = normalizeCode(code); return n ? quotes.value[n]?.name ?? '' : '' },
  )
  if (!res.archived.length) return
  groups.value = res.groups
  history.value = [...res.archived, ...history.value]
  // 通知已打开的历史独立窗口刷新
  if (isDesktop) emit('history-changed', 'main').catch(() => {})
}

// ---- 历史交易记录：桌面端打开独立窗口，网页端使用弹窗 ----
const historyVisible = ref(false)
const historyCount = computed(() => history.value.length)
let unlistenHistory: (() => void) | null = null
let unlistenData: (() => void) | null = null

async function openHistory() {
  if (!isDesktop) {
    historyVisible.value = true
    return
  }
  try {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
    const existing = await WebviewWindow.getByLabel('history')
    if (existing) {
      await existing.show()
      await existing.setFocus()
      return
    }
    new WebviewWindow('history', {
      url: `index.html?view=history${panelMode.value ? '&theme=dark' : ''}`,
      title: '历史交易记录 · 浮盈',
      width: 520,
      height: 560,
      minWidth: 420,
      minHeight: 360,
      center: true,
      resizable: true,
      decorations: false,
      transparent: true,
      shadow: true,
    })
  } catch {
    historyVisible.value = true
  }
}

async function notifyHistoryChanged() {
  if (isDesktop) emit('history-changed', 'history').catch(() => {})
}

async function removeHistory(index: number) {
  history.value.splice(index, 1)
  await notifyHistoryChanged()
}

async function clearHistory() {
  history.value = []
  await notifyHistoryChanged()
}

onMounted(async () => {
  if (!isDesktop) return
  try {
    unlistenHistory = await listen<string>('history-changed', async e => {
      if (e.payload !== 'history') return
      if (dbOk) {
        try { history.value = await readHistory() } catch { /* 忽略 */ }
      } else {
        history.value = loadHistory()
      }
    })
    // 浮窗与状态栏面板互相同步：另一窗口保存后重读数据库
    unlistenData = await listen<string>('data-changed', e => {
      if (e.payload !== windowLabel) syncFromDb()
    })
    window.addEventListener('focus', syncFromDb)
    document.addEventListener('visibilitychange', onDocVisible)
  } catch { /* 忽略 */ }
})

function onDocVisible() {
  if (document.visibilityState === 'visible') syncFromDb()
}

onBeforeUnmount(() => {
  unlistenHistory?.()
  unlistenData?.()
  window.removeEventListener('focus', syncFromDb)
  document.removeEventListener('visibilitychange', onDocVisible)
  clearTimeout(syncTimer)
  historyDialogRo?.disconnect()
})

const hintOf = (gv: GroupView) => HINTS[gv.qstate]
const isErrHint = (gv: GroupView) => gv.qstate === 'badcode' || gv.qstate === 'notfound' || gv.qstate === 'error'
const trendOf = (d: Decimal | null | undefined) => (!d ? '' : d.gt(0) ? 'up' : d.lt(0) ? 'down' : 'flat')
const arrowOf = (d: Decimal) => (d.gt(0) ? '▲' : d.lt(0) ? '▼' : '•')

// 组头代码：默认展示证券简称，hover 显示代码；聚焦时切回代码供手动修改，失焦后恢复展示简称
const editingId = ref<number | null>(null)
const displayOf = (g: Group, gv: GroupView) => gv.quote?.name || g.code.trim()

function onCodeFocus(g: Group) {
  editingId.value = g.id
  nextTick(() => {
    const el = document.getElementById('code-input-' + g.id) as HTMLInputElement | null
    el?.select()
  })
}

// ---- 按名称/关键字搜索代码：输入不是合法代码时联想，回车或失焦自动取第一条并保存代码 ----
const suggestions = ref<StockHit[]>([])
const suggestForId = ref<number | null>(null)
const activeSuggest = ref(0)
let searchTimer: ReturnType<typeof setTimeout> | undefined
let searchSeq = 0

function closeSuggest() {
  suggestForId.value = null
  suggestions.value = []
  activeSuggest.value = 0
}

function onCodeInput(g: Group, val: string) {
  g.code = val
  clearTimeout(searchTimer)
  closeSuggest()
  const q = val.trim()
  if (q === '' || normalizeCode(q)) return
  const my = ++searchSeq
  searchTimer = setTimeout(async () => {
    try {
      const hits = await searchStocks(q)
      if (my !== searchSeq || editingId.value !== g.id) return
      if (hits.length) {
        suggestions.value = hits.slice(0, 6)
        suggestForId.value = g.id
        activeSuggest.value = 0
      }
    } catch { /* 搜索失败不打扰输入，可直接输入代码 */ }
  }, 280)
}

function pickStock(g: Group, hit: StockHit) {
  ++searchSeq
  clearTimeout(searchTimer)
  closeSuggest()
  g.code = hit.code
  editingId.value = null
  const el = document.getElementById('code-input-' + g.id) as HTMLInputElement | null
  el?.blur()
}

function onCodeBlur(g: Group) {
  if (suggestForId.value === g.id && suggestions.value.length && !normalizeCode(g.code)) {
    pickStock(g, suggestions.value[activeSuggest.value] ?? suggestions.value[0])
    return
  }
  closeSuggest()
  editingId.value = null
}

function onCodeKeydown(g: Group, e: KeyboardEvent) {
  if (e.isComposing) return
  if (suggestForId.value !== g.id || !suggestions.value.length) {
    if (e.key === 'Enter') writingBlur(g)
    return
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeSuggest.value = (activeSuggest.value + 1) % suggestions.value.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    activeSuggest.value = (activeSuggest.value - 1 + suggestions.value.length) % suggestions.value.length
  } else if (e.key === 'Enter') {
    e.preventDefault()
    pickStock(g, suggestions.value[activeSuggest.value])
  } else if (e.key === 'Escape') {
    e.preventDefault()
    closeSuggest()
  }
}

function writingBlur(g: Group) {
  const el = document.getElementById('code-input-' + g.id) as HTMLInputElement | null
  el?.blur()
}

function setBaseSide(t: Trade, s: Side) {
  t.baseSide = s
}

// ---- 增删 ----
function addGroup() {
  if (!storageReady.value) return
  groups.value.push({ id: uid(), code: '', trades: [makeTrade()] })
}

function removeGroup(id: number) {
  groups.value = groups.value.filter(g => g.id !== id)
}

function onGroupCommand(g: Group, cmd: string) {
  if (cmd === 'add') addTrade(g)
  else if (cmd === 'remove') removeGroup(g.id)
}

function addTrade(g: Group) {
  g.trades.push(makeTrade())
}

function removeTrade(g: Group, tid: number) {
  g.trades = g.trades.filter(t => t.id !== tid)
  if (expandedTradeId.value === tid) expandedTradeId.value = null
}

// 时间/备注默认收起为一行摘要，点击时间展开编辑
const expandedTradeId = ref<number | null>(null)
function toggleMeta(id: number) {
  expandedTradeId.value = expandedTradeId.value === id ? null : id
}

// ---- 窗口置顶（仅桌面端显示按钮；偏好记忆到 localStorage） ----
const isDesktop = isTauri()
const isMacDesktop = isDesktop && /Mac/i.test(navigator.userAgent)
// 桌面端禁用 WebView 原生右键菜单（避免出现 Reload）
if (isDesktop) window.addEventListener('contextmenu', e => e.preventDefault())
const pinned = ref(false)
// 默认只看每笔明细；点工具栏 Σ 才展开每组累计与底部合计
const showTotals = ref(false)
const PIN_KEY = 'floatpnl-pin-v1'

// 状态栏面板是独立窗口（label = panel）：点击托盘图标从菜单栏下方弹出，失焦自动收起；与浮窗共存
const panelMode = ref(isTauri() && getCurrentWindow().label === 'panel')

function onPagePointerDown(e: PointerEvent) {
  if (panelMode.value) return
  onDragPointerDown(e)
}

onMounted(async () => {
  if (!isDesktop) return
  try {
    const win = getCurrentWindow()
    let want = false
    try { want = localStorage.getItem(PIN_KEY) === '1' } catch { /* 忽略 */ }
    if (want) await win.setAlwaysOnTop(true)
    pinned.value = await win.isAlwaysOnTop()
  } catch { /* 查询/设置失败不影响页面使用 */ }
})

async function togglePin() {
  const next = !pinned.value
  try {
    await getCurrentWindow().setAlwaysOnTop(next)
    pinned.value = next
    try { localStorage.setItem(PIN_KEY, next ? '1' : '0') } catch { /* 忽略 */ }
  } catch { /* 设置失败保持原状态 */ }
}

function hideWindow() {
  if (chartOpen.value) {
    cancelChartHide()
    hideChartWindow()
  }
  if (panelMode.value) {
    getCurrentWindow().hide().catch(() => {})
    return
  }
  // 隐藏主窗口时同步托盘菜单文案（显示主窗口 / 隐藏主窗口）
  invoke('hide_main_window').catch(() => { getCurrentWindow().hide().catch(() => {}) })
}

// ---- 分时 / 日 / 周 / 年图表：桌面端独立浮窗，网页端 el-popover，交互延迟保持一致 ----
const CHART_SHOW_DELAY = 180
const CHART_HIDE_DELAY = 300
const chartOpen = ref<string | null>(null)
const isHkCode = (code: string) => normalizeCode(code)?.startsWith('hk') ?? false
let chartWin: WebviewWindow | null = null
let chartShowTimer = 0
let chartHideTimer = 0
let chartWatchTimer = 0
let chartLastInsideAt = 0
let chartAnchor: DOMRect | null = null
let unlistenChartHover: (() => void) | null = null
let unlistenChartReady: (() => void) | null = null

async function getChartWindow(): Promise<WebviewWindow | null> {
  if (chartWin) return chartWin
  try {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
    chartWin = await WebviewWindow.getByLabel('chart')
  } catch { chartWin = null }
  return chartWin
}

function buildChartPayload(code: string): ChartPayload | null {
  const gi = groups.value.findIndex(g => normalizeCode(g.code) === code)
  if (gi < 0) return null
  const g = groups.value[gi]
  const gv = groupViews.value[gi]
  const todayList = todayTrades(g)
  const past = history.value
    .filter(h => normalizeCode(h.code) === code)
    .map(h => ({ date: h.date, side: h.baseSide }))
  const day = gv.day
  return {
    code,
    raw: g.code,
    name: gv.quote?.name || '',
    codeText: normalizeCode(g.code) || g.code.trim(),
    price: gv.quote ? formatPrice(gv.quote.price) : '—',
    prevClose: gv.quote?.prevClose || '',
    dayText: day ? `${formatSigned(day.pct, 2, true)}%` : '',
    dayTrend: day ? (day.pct.gt(0) ? 'up' : day.pct.lt(0) ? 'down' : 'flat') : '',
    hk: isHkCode(g.code),
    dark: panelMode.value,
    trades: todayList.map(t => ({ side: t.baseSide, time: t.time, price: t.basePrice })),
    dayTrades: [...past, ...todayList.map(t => ({ date: t.date, side: t.baseSide }))],
  }
}

const activeChartPayload = computed(() => (chartOpen.value && isDesktop ? buildChartPayload(chartOpen.value) : null))

// 网页端用 el-popover 展示图表（桌面端仍是独立浮窗）
const webChartCode = ref<string | null>(null)
const webChartPayload = computed<ChartPayload | null>(() => {
  if (isDesktop || !webChartCode.value) return null
  return buildChartPayload(webChartCode.value)
})

function onWebPopoverShow(code: string) {
  if (isDesktop) return
  const norm = normalizeCode(code)
  if (norm) webChartCode.value = norm
}

function onWebPopoverHide(code: string) {
  if (isDesktop) return
  if (webChartCode.value === normalizeCode(code)) webChartCode.value = null
}

async function showChartWindow() {
  const code = chartOpen.value
  if (!code || !isDesktop) return
  const p = buildChartPayload(code)
  if (!p) return
  const win = await getChartWindow()
  if (!win) return
  try {
    const main = getCurrentWindow()
    const [pos, scale] = await Promise.all([main.outerPosition(), main.scaleFactor()])
    const left = pos.x / scale
    const top = pos.y / scale
    const availW = window.screen.availWidth || 1440
    const availH = window.screen.availHeight || 900
    // 图表浮窗紧贴主窗口面板侧边（优先右侧，其次左侧），不遮挡列表，便于继续 hover 其他分组
    const panelRect = (document.querySelector('.panel') as HTMLElement | null)?.getBoundingClientRect()
    const panelLeft = left + (panelRect?.left ?? 0)
    const panelRight = left + (panelRect?.right ?? 560)
    const gap = 4
    const pad = 8 // 图表窗口自身的透明外边距
    let x = panelRight + gap - pad
    if (x + 560 > availW - 4) {
      const leftX = panelLeft - gap - 560 + pad
      x = leftX >= 4 ? leftX : Math.max(4, availW - 560 - 4)
    }
    let y = top + (chartAnchor ? chartAnchor.top - pad : 80)
    y = Math.max(8, Math.min(y, availH - 300))
    await win.setPosition(new LogicalPosition(Math.round(x), Math.round(y)))
    await emitTo('chart', 'chart-payload', p)
    await invoke('show_chart_window')
  } catch { /* 忽略 */ }
}

function hideChartWindow() {
  stopChartWatch()
  cancelChartHide()
  chartOpen.value = null
  getChartWindow().then(w => w?.hide()).catch(() => {})
  // 面板模式：图表窗口抢过焦点后，面板失焦收起被跳过；图表关闭时若面板已失焦则一并收起
  if (panelMode.value && !document.hasFocus()) {
    window.setTimeout(() => {
      if (!chartOpen.value && !document.hasFocus()) getCurrentWindow().hide().catch(() => {})
    }, 80)
  }
}

function onChartShow(code: string) {
  const norm = normalizeCode(code)
  if (!norm) return
  chartOpen.value = norm
  showChartWindow()
}

function hoveringStats() {
  return !!document.querySelector('.group-stats:hover')
}

function onChartHover(code: string, e?: MouseEvent) {
  if (e?.currentTarget instanceof HTMLElement) chartAnchor = e.currentTarget.getBoundingClientRect()
  stopChartWatch()
  cancelChartHide()
  if (chartShowTimer) clearTimeout(chartShowTimer)
  const norm = normalizeCode(code)
  if (!norm) return
  if (chartOpen.value === norm) {
    showChartWindow()
    return
  }
  chartShowTimer = window.setTimeout(() => onChartShow(code), CHART_SHOW_DELAY)
}

function cancelChartHide() {
  if (chartHideTimer) { clearTimeout(chartHideTimer); chartHideTimer = 0 }
}

function stopChartWatch() {
  if (chartWatchTimer) { clearInterval(chartWatchTimer); chartWatchTimer = 0 }
}

// 图表浮窗不抢焦点，WebView 可能收不到 mouseenter；轮询系统鼠标位置，离开图表后再收起
function startChartWatch() {
  if (chartWatchTimer) return
  chartLastInsideAt = Date.now()
  chartWatchTimer = window.setInterval(async () => {
    if (!chartOpen.value) { stopChartWatch(); return }
    if (hoveringStats()) { stopChartWatch(); return }
    let inside = false
    try { inside = await invoke<boolean>('pointer_in_chart') } catch { inside = false }
    if (inside) { chartLastInsideAt = Date.now(); return }
    if (hoveringStats()) { stopChartWatch(); return }
    // 与 popover hideAfter 一致：从离开图表浮窗起共等待 300ms 再收起
    const elapsed = Date.now() - chartLastInsideAt
    stopChartWatch()
    scheduleChartHide(Math.max(0, CHART_HIDE_DELAY - elapsed))
  }, 100)
}

function scheduleChartHide(delay = CHART_HIDE_DELAY) {
  cancelChartHide()
  chartHideTimer = window.setTimeout(async () => {
    chartHideTimer = 0
    if (!chartOpen.value || hoveringStats()) return
    let inside = false
    try { inside = await invoke<boolean>('pointer_in_chart') } catch { inside = false }
    if (!chartOpen.value) return
    // 鼠标没进入图表浮窗，直接收起；进入了则持续监测，移出后再收起
    if (inside) { startChartWatch(); return }
    hideChartWindow()
  }, delay)
}

// 鼠标进入图表窗口时取消收起；离开图表窗口时按延迟收起
function onChartWindowHover(inside: boolean) {
  if (!chartOpen.value) return
  if (inside) {
    cancelChartHide()
    stopChartWatch()
    return
  }
  if (!hoveringStats()) scheduleChartHide()
}

// 离开分组统计区或主窗口时延迟收起，留出移到图表浮窗或下一个分组的时间
function onChartLeaveStats() {
  if (chartShowTimer) { clearTimeout(chartShowTimer); chartShowTimer = 0 }
  if (chartOpen.value) scheduleChartHide()
}

function onChartLeavePage() {
  if (chartShowTimer) { clearTimeout(chartShowTimer); chartShowTimer = 0 }
  if (chartOpen.value) scheduleChartHide()
}

// 行情每秒刷新时同步更新图表浮窗标题与标记
watch(activeChartPayload, p => {
  if (!p || !chartOpen.value) return
  emitTo('chart', 'chart-payload', p).catch(() => {})
})

onMounted(async () => {
  if (!isDesktop) return
  try {
    unlistenChartHover = await listen<boolean>('chart-hover', e => {
      onChartWindowHover(e.payload)
    })
    unlistenChartReady = await listen('chart-ready', () => {
      if (!chartOpen.value) return
      const p = buildChartPayload(chartOpen.value)
      if (p) emitTo('chart', 'chart-payload', p).catch(() => {})
    })
  } catch { /* 忽略 */ }
})

onBeforeUnmount(() => {
  clearTimeout(chartShowTimer)
  clearTimeout(chartHideTimer)
  stopChartWatch()
  unlistenChartHover?.()
  unlistenChartReady?.()
})

// ---- 桌面浮窗：窗口高度随内容自适应，宽度固定；名称联想展开时预留底部空间 ----
const pageEl = ref<HTMLElement | null>(null)
const groupsEl = ref<HTMLElement | null>(null)
const groupsMaxH = ref(0)
const WIN_WIDTH = 560
let fitRaf = 0
let lastFitH = 0

// 历史弹窗按实际高度撑开窗口（空态或内容少时不产生大片空白）
const historyDialogH = ref(0)
let historyDialogEl: HTMLElement | null = null
let historyDialogRo: ResizeObserver | null = null

async function syncHistoryDialog() {
  await nextTick()
  const el = document.querySelector('.history-dialog') as HTMLElement | null
  if (!el || !historyVisible.value) {
    historyDialogRo?.disconnect()
    historyDialogRo = null
    historyDialogEl = null
    historyDialogH.value = 0
    fitWindow()
    return
  }
  if (el !== historyDialogEl) {
    historyDialogRo?.disconnect()
    historyDialogEl = el
    historyDialogRo = new ResizeObserver(() => {
      const h = el.getBoundingClientRect().height
      if (Math.abs(h - historyDialogH.value) >= 1) {
        historyDialogH.value = h
        fitWindow()
      }
    })
    historyDialogRo.observe(el)
  }
  historyDialogH.value = el.getBoundingClientRect().height
  fitWindow()
}

function fitWindow() {
  if (!isDesktop) return
  cancelAnimationFrame(fitRaf)
  fitRaf = requestAnimationFrame(async () => {
    const el = pageEl.value
    if (!el) return
    const maxH = Math.max(240, (window.screen.availHeight || 900) - 80)
    const groups = groupsEl.value
    // 列表被限高滚动时，把未展示部分加回来得到自然高度
    const contentH = groups?.scrollHeight ?? 0
    const wrap = el.querySelector('.groups-scroll .el-scrollbar__wrap') as HTMLElement | null
    const hiddenGroups = wrap ? Math.max(0, contentH - wrap.clientHeight) : 0
    const baseH = Math.ceil(el.getBoundingClientRect().height + hiddenGroups) + 1
    const extra = suggestForId.value && suggestions.value.length ? 236 : 0
    const dialogH = historyVisible.value ? Math.ceil(historyDialogH.value) + 20 : 0
    // 内容超高时压缩列表并内部滚动，保证顶部工具栏和底部图表始终留在窗口内
    const fit = computeWindowFit({
      naturalH: baseH,
      maxH,
      groupsScrollH: contentH,
      extra,
      dialogH,
      historyVisible: historyVisible.value,
    })
    groupsMaxH.value = fit.groupsMaxH
    const h = fit.windowH
    if (Math.abs(h - lastFitH) < 1) return
    lastFitH = h
    try {
      await getCurrentWindow().setSize(new LogicalSize(WIN_WIDTH, h))
    } catch { lastFitH = 0 }
  })
}

useResizeObserver(pageEl, fitWindow)
watch([suggestForId, suggestions], fitWindow)
watch(historyVisible, () => { syncHistoryDialog() })
onMounted(fitWindow)

// 价格/数量用纯文本输入：保留原始字符串（尾随 0、长小数不丢），只保留数字与小数点
function cleanNum(val: string) {
  return val
    .replace(/[\uFF10-\uFF19]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[．。]/g, '.')
    .replace(/[^\d.]/g, '')
}
function onBasePrice(t: Trade, val: string) {
  t.basePrice = cleanNum(val)
}
function onQty(t: Trade, val: string) {
  t.qty = cleanNum(val)
}

// 切换 数量/金额 输入：按基准价保留等价头寸
function setQtyMode(t: Trade, mode: string) {
  const next: QtyMode = mode === 'amount' ? 'amount' : 'qty'
  if (t.qtyMode === next) return
  t.qty = convertQtyValue(t.qty, t.basePrice, next)
  t.qtyMode = next
}

// 步进控制：价格 ±0.001、数量/金额 ±1，用 Decimal 计算避免浮点误差，保留原始格式
function stepNum(t: Trade, field: 'basePrice' | 'qty', dir: 1 | -1) {
  const raw = t[field].trim()
  let cur: Decimal
  try {
    cur = raw === '' ? new Decimal(0) : new Decimal(raw)
    if (!cur.isFinite()) cur = new Decimal(0)
  } catch {
    cur = new Decimal(0)
  }
  const step = new Decimal(field === 'basePrice' ? '0.001' : '1')
  const next = dir > 0 ? cur.plus(step) : cur.minus(step)
  t[field] = (next.isNegative() ? new Decimal(0) : next).toFixed()
}

function canDec(v: string): boolean {
  const raw = v.trim()
  if (raw === '') return false
  try {
    const d = new Decimal(raw)
    return d.isFinite() && d.gt(0)
  } catch {
    return false
  }
}

function onNumKeydown(t: Trade, field: 'basePrice' | 'qty', e: KeyboardEvent) {
  if (e.isComposing) return
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    stepNum(t, field, 1)
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    stepNum(t, field, -1)
  }
}
</script>

<template>
  <div ref="pageEl" class="page" :class="{ 'is-desktop': isDesktop, 'mac-overlay': isMacDesktop, 'panel-mode': panelMode }" @pointerdown="onPagePointerDown" @mouseleave="onChartLeavePage">
    <section class="panel" data-drag-region>
      <div class="panel-head" data-drag-region>
      <div class="toolbar" data-drag-region>
        <div class="toolbar-left">
          <el-tooltip :content="autoOn ? '交易时段，每秒自动刷新' : '非交易时段，不自动刷新；可点刷新手动更新'" placement="bottom" :show-after="200">
            <span class="quote-msg toolbar-clock" data-drag-region>{{ clock }}{{ autoOn ? '' : ' · 休市' }}</span>
          </el-tooltip>
          <el-tooltip content="刷新行情" placement="bottom" :show-after="200">
            <span class="tip-wrap">
              <button
                type="button"
                class="tool-icon"
                :class="{ spinning: manualLoading }"
                :disabled="manualLoading"
                aria-label="刷新行情"
                @click="manualRefresh"
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 12a8 8 0 1 1-2.34-5.66" />
                  <polyline points="20 4 20 10 14 10" />
                </svg>
              </button>
            </span>
          </el-tooltip>
          <span v-if="loadState === 'error'" class="quote-msg err" data-drag-region>行情更新失败</span>
        </div>
        <div class="toolbar-right">
          <el-tooltip :content="historyCount ? `历史记录 · ${historyCount} 笔` : '历史记录'" placement="bottom" :show-after="200">
            <button
              type="button"
              class="tool-icon"
              aria-label="历史交易记录"
              @click="openHistory"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 2.6-6.3" />
                <polyline points="3 4 3 9 8 9" />
                <polyline points="12 7.5 12 12 15 14" />
              </svg>
            </button>
          </el-tooltip>
          <el-tooltip :content="showTotals ? '隐藏累计与合计' : '显示累计与合计'" placement="bottom" :show-after="200">
            <button
              type="button"
              class="tool-icon sum-btn"
              :class="{ active: showTotals }"
              :aria-pressed="showTotals"
              :aria-label="showTotals ? '隐藏累计与合计' : '显示累计与合计'"
              @click="showTotals = !showTotals"
            >Σ</button>
          </el-tooltip>
          <el-tooltip v-if="isDesktop && !panelMode" :content="pinned ? '取消窗口置顶' : '窗口置顶'" placement="bottom" :show-after="200">
            <button
              type="button"
              class="tool-icon pin-btn"
              :class="{ active: pinned }"
              :aria-pressed="pinned"
              :aria-label="pinned ? '取消窗口置顶' : '窗口置顶'"
              @click="togglePin"
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                <path d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z" />
              </svg>
            </button>
          </el-tooltip>
          <el-tooltip v-if="isDesktop && !panelMode" content="隐藏窗口" placement="bottom" :show-after="200">
            <button
              type="button"
              class="tool-icon hide-btn"
              aria-label="隐藏窗口"
              @click="hideWindow"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                <path d="M5 12h14" />
              </svg>
            </button>
          </el-tooltip>
        </div>
      </div>

      <div v-if="market" class="market-bar" data-drag-region>
        <el-tooltip content="沪深两市当日累计成交额" placement="bottom" :show-after="200">
          <span class="market-item">
            <span class="stat-label">当日成交</span>
            <span class="stat-value num">{{ marketYi ? formatDecimal(marketYi, 0) : '—' }}亿</span>
          </span>
        </el-tooltip>
        <el-tooltip v-if="marketDiff" content="较上一交易日同一时间成交额差（放量为正）" placement="bottom" :show-after="200">
          <span class="market-item">
            <span class="stat-label">较上日</span>
            <span class="stat-value num" :class="trendOf(marketDiff)">{{ formatSigned(marketDiff!, 0) }}亿</span>
          </span>
        </el-tooltip>
        <el-tooltip :content="`沪深两市：上涨 ${market.up} · 平盘 ${market.flat} · 下跌 ${market.down}`" placement="bottom" :show-after="200">
          <span class="market-item">
            <span class="stat-label">涨跌家数</span>
            <span class="stat-value num up">{{ market.up }}</span>
            <span class="market-sep">/</span>
            <span class="stat-value num down">{{ market.down }}</span>
          </span>
        </el-tooltip>
      </div>
      </div>

      <el-scrollbar
        v-if="groups.length"
        class="groups-scroll"
        :class="{ constrained: groupsMaxH > 0 }"
        :max-height="groupsMaxH > 0 ? groupsMaxH + 'px' : undefined"
      >
        <div ref="groupsEl" class="groups">
        <section v-for="(g, gi) in groups" :key="g.id" class="group">
          <div class="group-head" data-drag-region>
            <div class="group-id">
              <el-tooltip
                :content="g.code.trim()"
                :disabled="!g.code.trim() || editingId === g.id || suggestForId === g.id"
                placement="top"
                :show-after="120"
              >
                <el-input
                  :id="'code-input-' + g.id"
                  :model-value="editingId === g.id ? g.code : displayOf(g, groupViews[gi])"
                  class="cell-input code-input"
                  placeholder="代码或名称，如 512480 / 半导体"
                  @update:model-value="val => onCodeInput(g, val)"
                  @focus="onCodeFocus(g)"
                  @blur="onCodeBlur(g)"
                  @keydown="e => onCodeKeydown(g, e as KeyboardEvent)"
                />
              </el-tooltip>
              <span v-if="editingId !== g.id && hintOf(groupViews[gi])" class="quote-name" :class="{ 'hint-err': isErrHint(groupViews[gi]) }">
                {{ hintOf(groupViews[gi]) }}
              </span>
              <div v-if="suggestForId === g.id && suggestions.length" class="suggest" role="listbox" aria-label="匹配的证券">
                <button
                  v-for="(h, hi) in suggestions"
                  :key="h.market + h.code"
                  type="button"
                  class="suggest-item"
                  :class="{ active: hi === activeSuggest }"
                  role="option"
                  :aria-selected="hi === activeSuggest"
                  @mousedown.prevent
                  @mouseenter="activeSuggest = hi"
                  @click="pickStock(g, h)"
                >
                  <span class="suggest-name">{{ h.name }}</span>
                  <span class="suggest-code">{{ h.code }}<template v-if="h.type"> · {{ h.type }}</template></span>
                </button>
              </div>
            </div>

              <el-popover
                :disabled="isDesktop"
                trigger="hover"
                placement="right-start"
                :offset="6"
                :width="560"
                :show-after="CHART_SHOW_DELAY"
                :hide-after="CHART_HIDE_DELAY"
                :show-arrow="false"
                popper-class="chart-popover"
                @before-enter="onWebPopoverShow(g.code)"
                @after-leave="onWebPopoverHide(g.code)"
              >
                <template #reference>
                  <div class="group-stats" @mouseenter="isDesktop && onChartHover(g.code, $event)" @mouseleave="isDesktop && onChartLeaveStats">
                    <div class="stat">
                      <span class="stat-label">现价</span>
                      <span class="stat-value">{{ groupViews[gi].quote ? formatPrice(groupViews[gi].quote!.price) : '—' }}</span>
                    </div>
                    <el-tooltip
                      v-if="groupViews[gi].day"
                      :content="`今日涨跌（相对昨收 ${formatPrice(groupViews[gi].quote!.prevClose)}）：涨跌额 ${formatSigned(groupViews[gi].day!.diff, 6)}，涨跌幅 ${formatSigned(groupViews[gi].day!.pct, 2, true)}%`"
                      placement="top"
                      :show-after="200"
                    >
                      <div class="stat">
                        <span class="stat-label">今日</span>
                        <span class="stat-value num" :class="trendOf(groupViews[gi].day!.pct)">
                          {{ formatSigned(groupViews[gi].day!.pct, 2, true) }}%
                        </span>
                      </div>
                    </el-tooltip>
                    <el-tooltip v-if="showTotals" content="累计盈亏金额 = Σ(卖出金额 − 买入金额)；累计收益率 = 累计金额 ÷ Σ 买入金额" placement="top" :show-after="200">
                      <div class="stat">
                        <span class="stat-label">累计</span>
                        <span class="stat-value num" :class="trendOf(groupViews[gi].subtotal)">
                          {{ groupViews[gi].subtotal ? formatSigned(groupViews[gi].subtotal!, 6) : '—' }}
                          <span v-if="groupViews[gi].subtotalPct" class="stat-pct">({{ formatSigned(groupViews[gi].subtotalPct!, 2, true) }}%)</span>
                        </span>
                      </div>
                    </el-tooltip>
                  </div>
                </template>
                <ChartPanel v-if="webChartPayload && webChartCode === normalizeCode(g.code)" :payload="webChartPayload" />
              </el-popover>

            <el-tooltip content="更多操作" placement="bottom-end" :show-after="200">
              <el-dropdown trigger="click" placement="bottom-end" @command="cmd => onGroupCommand(g, cmd)">
                <button type="button" class="tool-icon more-btn" aria-label="更多操作">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                    <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
                  </svg>
                </button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="add">添加一笔</el-dropdown-item>
                    <el-dropdown-item command="remove" divided>删除代码</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </el-tooltip>
          </div>

          <div v-if="todayTrades(g).length" class="trades">
            <div v-for="(t, ti) in todayTrades(g)" :key="t.id" class="trade">
              <div class="trade-main" data-drag-region>
                <el-tooltip content="编辑时间与备注" placement="top" :show-after="300">
                  <button
                    type="button"
                    class="meta-btn"
                    :class="{ open: expandedTradeId === t.id }"
                    :aria-expanded="expandedTradeId === t.id"
                    @click="toggleMeta(t.id)"
                  >
                    <span>{{ t.time || '--:--' }}</span>
                    <span v-if="t.note" class="meta-note">· {{ t.note }}</span>
                  </button>
                </el-tooltip>

                <div class="side-toggle" role="group" aria-label="基准方向">
                  <button type="button" class="side-btn" :class="{ 'active-buy': t.baseSide === 'buy' }" :aria-pressed="t.baseSide === 'buy'" @click="setBaseSide(t, 'buy')">买入</button>
                  <button type="button" class="side-btn" :class="{ 'active-sell': t.baseSide === 'sell' }" :aria-pressed="t.baseSide === 'sell'" @click="setBaseSide(t, 'sell')">卖出</button>
                </div>
                <el-input
                  :model-value="t.basePrice"
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="0.000"
                  class="cell-input cell-number"
                  @update:model-value="val => onBasePrice(t, val)"
                  @keydown="e => onNumKeydown(t, 'basePrice', e as KeyboardEvent)"
                >
                  <template #prefix><span class="in-prefix">价</span></template>
                  <template #suffix>
                    <span class="spin">
                      <el-tooltip content="价格 +0.001" placement="top" :show-after="300">
                        <button type="button" class="spin-btn" tabindex="-1" aria-label="价格增加 0.001" @mousedown.prevent @click="stepNum(t, 'basePrice', 1)">
                          <svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="2,6.5 5,3.5 8,6.5" /></svg>
                        </button>
                      </el-tooltip>
                      <el-tooltip content="价格 -0.001" placement="top" :show-after="300">
                        <span class="tip-wrap">
                          <button type="button" class="spin-btn" tabindex="-1" aria-label="价格减少 0.001" :disabled="!canDec(t.basePrice)" @mousedown.prevent @click="stepNum(t, 'basePrice', -1)">
                            <svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="2,3.5 5,6.5 8,3.5" /></svg>
                          </button>
                        </span>
                      </el-tooltip>
                    </span>
                  </template>
                </el-input>
                <el-input
                  :model-value="t.qty"
                  inputmode="decimal"
                  autocomplete="off"
                  :placeholder="t.qtyMode === 'amount' ? '金额' : '1'"
                  :title="t.qtyMode === 'amount'
                    ? `${t.baseSide === 'buy' ? '买入' : '卖出'}金额（元），按基准价折算数量，另一条腿按同一数量计算`
                    : `${t.baseSide === 'buy' ? '买入' : '卖出'}数量（份/股），另一条腿按同一数量计算`"
                  class="cell-input cell-number cell-qty"
                  @update:model-value="val => onQty(t, val)"
                  @keydown="e => onNumKeydown(t, 'qty', e as KeyboardEvent)"
                >
                  <template #prefix>
                    <el-dropdown trigger="click" placement="bottom-start" @command="cmd => setQtyMode(t, cmd)">
                      <el-tooltip :content="t.qtyMode === 'amount' ? '当前按金额输入，点击切换为数量' : '当前按数量输入，点击切换为金额'" placement="top" :show-after="300">
                        <button
                          type="button"
                          class="in-prefix mode-prefix"
                          :aria-label="t.qtyMode === 'amount' ? '输入类型：金额，点击切换' : '输入类型：数量，点击切换'"
                          @mousedown.prevent
                        >
                          {{ t.qtyMode === 'amount' ? '额' : '量' }}
                          <svg viewBox="0 0 10 10" width="6" height="6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="2,3.5 5,6.5 8,3.5" /></svg>
                        </button>
                      </el-tooltip>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item command="qty">数量（份/股）</el-dropdown-item>
                          <el-dropdown-item command="amount">金额（元）</el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </template>
                  <template #suffix>
                    <span class="spin">
                      <el-tooltip :content="`${t.qtyMode === 'amount' ? '金额' : '数量'} +1`" placement="top" :show-after="300">
                        <button type="button" class="spin-btn" tabindex="-1" :aria-label="`${t.qtyMode === 'amount' ? '金额' : '数量'}增加 1`" @mousedown.prevent @click="stepNum(t, 'qty', 1)">
                          <svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="2,6.5 5,3.5 8,6.5" /></svg>
                        </button>
                      </el-tooltip>
                      <el-tooltip :content="`${t.qtyMode === 'amount' ? '金额' : '数量'} -1`" placement="top" :show-after="300">
                        <span class="tip-wrap">
                          <button type="button" class="spin-btn" tabindex="-1" :aria-label="`${t.qtyMode === 'amount' ? '金额' : '数量'}减少 1`" :disabled="!canDec(t.qty)" @mousedown.prevent @click="stepNum(t, 'qty', -1)">
                            <svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="2,3.5 5,6.5 8,3.5" /></svg>
                          </button>
                        </span>
                      </el-tooltip>
                    </span>
                  </template>
                </el-input>
                <div class="diff-box">
                  <template v-if="groupViews[gi].trades[ti].kind === 'ok'">
                    <span class="num diff-num" :class="trendOf(groupViews[gi].trades[ti].amount)">
                      {{ formatSigned(groupViews[gi].trades[ti].amount!, 6) }}
                    </span>
                    <span class="pill" :class="trendOf(groupViews[gi].trades[ti].diff)">
                      <span class="arrow">{{ arrowOf(groupViews[gi].trades[ti].diff!) }}</span>
                      {{ formatSigned(groupViews[gi].trades[ti].pct!, 2, true) }}%
                    </span>
                  </template>
                  <span v-else-if="groupViews[gi].trades[ti].kind === 'badqty'" class="muted">数量无效</span>
                  <span v-else-if="groupViews[gi].trades[ti].kind === 'badbase'" class="muted">无法计算</span>
                  <span v-else-if="groupViews[gi].qstate === 'loading'" class="muted">加载中</span>
                  <span v-else class="muted">—</span>
                </div>

                <el-tooltip content="删除这笔交易" placement="top" :show-after="300">
                  <button type="button" class="icon-btn" aria-label="删除这笔交易" @click="removeTrade(g, t.id)">×</button>
                </el-tooltip>
              </div>

              <div v-if="expandedTradeId === t.id" class="trade-meta">
                <label class="meta-field">
                  <span class="meta-label">时间</span>
                  <el-time-picker
                    v-model="t.time"
                    format="HH:mm"
                    value-format="HH:mm"
                    placeholder="时间"
                    :clearable="false"
                    size="small"
                    class="time-pick"
                  />
                </label>
                <label class="meta-field note-field">
                  <span class="meta-label">备注</span>
                  <el-input v-model="t.note" size="small" maxlength="40" placeholder="备注（可选）" class="note-input" />
                </label>
              </div>
            </div>
          </div>

          <div v-else class="no-trades">暂无交易，点右上角 ⋯ 里的「添加一笔」</div>
        </section>
        </div>
      </el-scrollbar>

      <button type="button" class="add-code-row" @click="addGroup">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
        添加代码
      </button>

      <div v-if="groups.length && showTotals" class="summary">
        <span class="summary-label">全部合计盈亏</span>
        <template v-if="totals.length">
          <span v-for="t in totals" :key="t.cur" class="summary-value num" :class="trendOf(t.sum)">
            {{ formatSigned(t.sum, 6) }}<span v-if="totals.length > 1" class="summary-cur">{{ t.cur }}</span>
          </span>
        </template>
        <span v-else class="summary-value">—</span>
        <span class="summary-hint">{{ groups.length }} 个代码 · {{ tradeCount }} 笔</span>
      </div>
    </section>

    <el-dialog v-model="historyVisible" title="历史交易记录" width="min(490px, 92vw)" align-center append-to-body class="history-dialog">
      <div v-if="!historyCount" class="history-empty">暂无历史记录</div>
      <HistoryList v-else :items="history" @remove="removeHistory" />
      <template #footer>
        <div class="history-foot">
          <el-popconfirm v-if="historyCount" title="确定清空全部历史记录？" confirm-button-text="清空" cancel-button-text="取消" @confirm="clearHistory">
            <template #reference>
              <el-button text size="small" type="danger">清空历史</el-button>
            </template>
          </el-popconfirm>
          <span v-else />
          <el-button round size="small" @click="historyVisible = false">关闭</el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page {
  max-width: 860px;
  margin: 0 auto;
  padding: 24px 14px 32px;
}

.market-bar {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  padding: 1px 0 4px;
  margin-bottom: 3px;
  border-bottom: 1px solid #f0f1f6;
}

.market-item {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  white-space: nowrap;
}

.market-sep {
  font-size: 11px;
  color: #9aa0b0;
}

/* 桌面浮窗：内容贴边，macOS 顶栏叠加时给红绿灯让位 */
.page.is-desktop {
  max-width: none;
  padding: 3px 6px 5px;
}

.page.mac-overlay .panel {
  border-radius: 12px;
}

.panel {
  background: #fff;
  border: 1px solid #ecedf3;
  border-radius: 12px;
  padding: 6px 10px 5px;
  box-shadow: 0 14px 34px -22px rgba(31, 41, 55, 0.25);
}

/* 顶部工具栏 + 市场概览吸顶，列表滚动时始终可见 */
.panel-head {
  position: sticky;
  top: 0;
  z-index: 20;
  background: #fff;
}

.chart-card {
  margin-top: 5px;
  padding: 5px 8px 4px;
  background: #fff;
  border: 1px solid #ecedf3;
  border-radius: 12px;
  box-shadow: 0 14px 34px -22px rgba(31, 41, 55, 0.25);
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 1px;
  -webkit-user-select: none;
  user-select: none;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-right: auto;
}

.toolbar-right {
  display: flex;
  align-items: center;
  gap: 5px;
}

.toolbar-clock {
  font-size: 12.5px;
  color: #5b6170;
}

.page.is-desktop .toolbar {
  cursor: grab;
}

.page.is-desktop .toolbar button {
  cursor: pointer;
}

.tip-wrap {
  display: inline-flex;
}

.tool-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid #e2e5ee;
  background: #fff;
  color: #8a90a0;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.tool-icon:hover:not(:disabled) {
  color: var(--el-color-primary);
  border-color: #cdcbf8;
  background: #f7f6ff;
}

.tool-icon:disabled {
  cursor: default;
}

.tool-icon:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 1px;
}

.tool-icon.active {
  color: var(--el-color-primary);
  border-color: #b9b5f6;
  background: #f0effd;
}

.sum-btn {
  font: inherit;
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
}

.tool-icon.spinning svg {
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.more-btn {
  border-color: transparent;
  background: transparent;
  color: #a6acbb;
}

.more-btn:hover:not(:disabled) {
  border-color: transparent;
  background: #f1f3f8;
  color: #475467;
}

.quote-msg {
  font-size: 11.5px;
  color: #9aa0b0;
  font-variant-numeric: tabular-nums;
}

.quote-msg.err {
  color: #d92d20;
}

.groups {
  display: flex;
  flex-direction: column;
}

/* 列表收起时不裁剪名称联想下拉；超高时交给 el-scrollbar 内部滚动 */
.groups-scroll.el-scrollbar {
  overflow: visible;
  /* 向右延伸到面板内边距，让滚动条贴住面板右边缘 */
  margin-right: -10px;
}

.groups-scroll.el-scrollbar :deep(.el-scrollbar__view) {
  padding-right: 10px;
}

.groups-scroll.el-scrollbar :deep(.el-scrollbar__bar.is-vertical) {
  right: 0;
}

.groups-scroll.el-scrollbar :deep(.el-scrollbar__wrap) {
  overflow: visible;
}

.groups-scroll.el-scrollbar.constrained {
  overflow: hidden;
}

.groups-scroll.el-scrollbar.constrained :deep(.el-scrollbar__wrap) {
  overflow: auto;
  overscroll-behavior: contain;
}

.group {
  padding: 6px 0 3px;
  border-top: 1px solid #f0f1f6;
}

.group:first-child {
  border-top: 0;
  padding-top: 0;
}

.group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.group-id {
  position: relative;
  flex: 1 1 120px;
  max-width: 220px;
  min-width: 110px;
  display: flex;
  flex-direction: column;
  gap: 0;
}

.suggest {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 30;
  margin-top: 4px;
  width: 270px;
  max-width: calc(100vw - 28px);
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  background: #fff;
  border: 1px solid #ecedf3;
  border-radius: 10px;
  box-shadow: 0 14px 34px -14px rgba(31, 41, 55, 0.35);
}

.suggest-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.suggest-item.active {
  background: #f0effd;
}

.suggest-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
  color: #1f2430;
}

.suggest-code {
  flex: none;
  font-size: 11.5px;
  color: #8a90a0;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.quote-name {
  display: block;
  line-height: 16px;
  padding-left: 4px;
  font-size: 12px;
  color: #8a90a0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.quote-name.hint-err {
  color: #d92d20;
}

.group-stats {
  display: flex;
  align-items: baseline;
  gap: 11px;
  margin-left: auto;
}

.stat {
  display: flex;
  align-items: baseline;
  gap: 4px;
  white-space: nowrap;
}

.stat-label {
  font-size: 11.5px;
  color: #9aa0b0;
}

.stat-value {
  font-size: 13.5px;
  font-weight: 700;
  color: #1f2430;
  font-variant-numeric: tabular-nums;
}

.stat-pct {
  font-size: 11px;
  font-weight: 600;
  opacity: 0.85;
}

.icon-btn:focus-visible,
.meta-btn:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 1px;
}

.trades {
  display: flex;
  flex-direction: column;
  margin-top: 2px;
}

.trade {
  padding: 2px 4px;
  border-radius: 8px;
  transition: background 0.15s;
}

.trade:hover {
  background: #fafbfe;
}

.trade-main {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.side-toggle {
  flex: none;
  display: inline-flex;
  gap: 1px;
  padding: 1px;
  border-radius: 6px;
  background: #f1f3f8;
}

.side-btn {
  border: 0;
  background: transparent;
  padding: 1px 4px;
  border-radius: 5px;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  color: #959cae;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.side-btn:hover {
  color: #475467;
}

.side-btn.active-buy {
  background: #fee4e2;
  color: #b42318;
}

.side-btn.active-sell {
  background: #d1fadf;
  color: #067647;
}

.side-btn:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 1px;
}

.diff-box {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  min-height: 22px;
}

.diff-num {
  font-size: 13.5px;
}

.meta-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 150px;
  border: 0;
  background: transparent;
  padding: 2px 5px;
  border-radius: 6px;
  font: inherit;
  font-size: 11px;
  color: #a0a7b8;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  cursor: pointer;
  transition: color 0.15s, background 0.15s;
}

.meta-btn:hover,
.meta-btn.open {
  background: #f1f3f8;
  color: #475467;
}

.meta-note {
  overflow: hidden;
  text-overflow: ellipsis;
}

.icon-btn {
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #c2c8d6;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: color 0.15s, background 0.15s, opacity 0.15s;
}

.trade:hover .icon-btn,
.trade:focus-within .icon-btn {
  opacity: 1;
}

@media (hover: none) {
  .icon-btn { opacity: 0.6; }
}

.icon-btn:hover {
  color: #b42318;
  background: #fee4e2;
}

.trade-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 7px;
  padding: 8px 10px;
  border-radius: 9px;
  background: #f7f8fc;
}

.meta-field {
  display: flex;
  align-items: center;
  gap: 6px;
}

.meta-label {
  flex: none;
  font-size: 12px;
  color: #969db0;
}

.meta-field :deep(.time-pick) {
  --el-date-editor-width: 100px;
  width: 100px;
}

.note-field {
  flex: 1;
  min-width: 150px;
}

.note-input {
  flex: 1;
}

.cell-input :deep(.el-input__wrapper) {
  padding: 1px 8px;
  border-radius: 7px;
  background: #f5f6fa;
  box-shadow: none;
  transition: box-shadow 0.15s, background 0.15s;
}

.cell-input :deep(.el-input__wrapper:hover) {
  background: #eef0f6;
}

.cell-input :deep(.el-input__wrapper.is-focus) {
  background: #fff;
  box-shadow: 0 0 0 1.5px var(--el-color-primary) inset;
}

.cell-input :deep(.el-input__inner) {
  height: 26px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: #2b3142;
}

.code-input :deep(.el-input__wrapper) {
  padding-left: 5px;
  background: transparent;
}

.code-input :deep(.el-input__wrapper:hover) {
  background: #f5f6fa;
}

.code-input :deep(.el-input__wrapper.is-focus) {
  background: #fff;
}

.code-input :deep(.el-input__inner) {
  font-weight: 700;
  font-size: 14px;
  letter-spacing: 0.3px;
}

.cell-number {
  flex: none;
  width: 90px;
}

.cell-number :deep(.el-input__wrapper) {
  padding: 1px 4px 1px 7px;
}

.cell-number :deep(.el-input__suffix-inner > :last-child) {
  margin-left: 2px;
}

.spin {
  display: inline-flex;
  flex-direction: column;
  gap: 1px;
}

.spin-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 10px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #9aa0b0;
  cursor: pointer;
  transition: color 0.12s, background 0.12s;
}

.spin-btn:hover:not(:disabled) {
  color: var(--el-color-primary);
  background: #eef0f6;
}

.spin-btn:disabled {
  color: #d9dde6;
  cursor: default;
}

.spin-btn svg {
  width: 7px;
  height: 7px;
}

.cell-number :deep(.el-input__prefix-inner > :last-child) {
  margin-right: 3px;
}

.in-prefix {
  font-size: 11px;
  color: #9aa0b0;
  line-height: 1;
}

.mode-prefix {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  margin-left: -3px;
  padding: 2px 2px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
  transition: color 0.12s, background 0.12s;
}

.mode-prefix:hover {
  color: var(--el-color-primary);
  background: #eef0f6;
}

.mode-prefix:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 1px;
}

.cell-number :deep(.el-input__inner) {
  text-align: left;
}

.cell-qty {
  width: 106px;
}

.cell-qty :deep(.el-input__inner) {
  font-size: 12.5px;
}

.meta-field :deep(.time-pick .el-input__wrapper),
.note-input :deep(.el-input__wrapper) {
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 0 0 1px #e8eaf2 inset;
}

.meta-field :deep(.time-pick .el-input__wrapper.is-focus),
.note-input :deep(.el-input__wrapper.is-focus) {
  background: #fff;
  box-shadow: 0 0 0 1.5px var(--el-color-primary) inset;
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
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  line-height: 1.4;
}

.pill.up { color: #b42318; background: #fee4e2; }
.pill.down { color: #067647; background: #d1fadf; }
.pill.flat { color: #475467; background: #f2f4f7; }

.arrow {
  font-size: 9px;
  transform: translateY(-0.5px);
}

.muted {
  color: #a6acbb;
  font-size: 12.5px;
  white-space: nowrap;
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

/* 日 / 周 / 年 K 线加高，蜡烛和买卖标记更清楚 */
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

.history-empty {
  padding: 22px 0;
  text-align: center;
  color: #9aa0b0;
  font-size: 13px;
}

.history-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.no-trades {
  padding: 4px 6px 2px;
  text-align: right;
  color: #a6acbb;
  font-size: 12px;
}

.add-code-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  margin-top: 3px;
  padding: 4px 0;
  border: 1px dashed #dfe3ee;
  border-radius: 8px;
  background: transparent;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  color: #7b8194;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.add-code-row:hover {
  color: var(--el-color-primary);
  border-color: #c7c3f7;
  background: #faf9ff;
}

.add-code-row:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 1px;
}

.summary {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 2px;
  padding-top: 5px;
  border-top: 1px solid #f0f1f6;
}

.summary-label {
  font-size: 12px;
  font-weight: 600;
  color: #7b8194;
}

.summary-value {
  font-size: 15px;
  font-weight: 800;
}

.summary-cur {
  margin-left: 3px;
  font-size: 11px;
  font-weight: 600;
  opacity: 0.7;
}

.summary-hint {
  margin-left: auto;
  font-size: 11.5px;
  color: #a6acbb;
}

@media (max-width: 640px) {
  .page { padding: 8px 8px 14px; }
  .panel { padding: 5px 8px 4px; border-radius: 11px; }
  .group { padding: 5px 0 3px; }
  .group-id { flex: 1 1 100px; min-width: 100px; }
  .group-stats { gap: 8px; }
  .stat-label { font-size: 11px; }
  .stat-value { font-size: 13px; }
  .stat-pct { font-size: 10.5px; }
  .trade-main { row-gap: 4px; }
  .meta-btn { max-width: 100px; }
}

/* ---- 状态栏面板模式：圆角深色浮层，点击菜单栏图标从下方弹出 ---- */
.page.is-desktop.panel-mode {
  background: transparent;
  padding: 8px;
}

.page.panel-mode .panel,
.page.panel-mode .chart-card {
  background: linear-gradient(180deg, #414145 0%, #2f2f33 100%);
  border-color: rgba(255, 255, 255, 0.08);
  box-shadow: 0 18px 40px -18px rgba(0, 0, 0, 0.65);
}

.page.panel-mode .panel {
  color: #e9eaee;
  border-radius: 20px;
  padding: 10px 12px 10px;
}

.page.panel-mode .panel-head {
  background: linear-gradient(180deg, #414145 0%, #3d3d41 100%);
}

.page.panel-mode .groups-scroll.el-scrollbar {
  margin-right: -12px;
}

.page.panel-mode .groups-scroll.el-scrollbar :deep(.el-scrollbar__view) {
  padding-right: 12px;
}

.page.panel-mode .chart-card {
  border-radius: 14px;
}

.page.panel-mode .toolbar {
  cursor: default;
}

.page.panel-mode .market-bar,
.page.panel-mode .group,
.page.panel-mode .summary {
  border-color: rgba(255, 255, 255, 0.09);
}

.page.panel-mode .toolbar-clock,
.page.panel-mode .quote-msg,
.page.panel-mode .stat-label,
.page.panel-mode .meta-label,
.page.panel-mode .in-prefix,
.page.panel-mode .quote-name,
.page.panel-mode .muted,
.page.panel-mode .suggest-code,
.page.panel-mode .intraday-code,
.page.panel-mode .intraday-empty,
.page.panel-mode .summary-hint,
.page.panel-mode .no-trades {
  color: #a9adba;
}

.page.panel-mode .quote-msg.err,
.page.panel-mode .quote-name.hint-err {
  color: #ff8a80;
}

.page.panel-mode .market-sep {
  color: #7e8391;
}

.page.panel-mode .stat-value,
.page.panel-mode .suggest-name,
.page.panel-mode .intraday-name,
.page.panel-mode .intraday-price {
  color: #f3f4f6;
}

.page.panel-mode .summary-label {
  color: #b9bdc9;
}

.page.panel-mode .up { color: #ff7b70; }
.page.panel-mode .down { color: #45d69a; }
.page.panel-mode .flat { color: #b4b8c4; }

.page.panel-mode .pill.up { color: #ff9a92; background: rgba(240, 68, 56, 0.24); }
.page.panel-mode .pill.down { color: #5ee0a8; background: rgba(18, 183, 106, 0.22); }
.page.panel-mode .pill.flat { color: #c4c8d2; background: rgba(255, 255, 255, 0.1); }

.page.panel-mode .tool-icon {
  background: rgba(255, 255, 255, 0.08);
  border-color: rgba(255, 255, 255, 0.14);
  color: #c9ccd6;
}

.page.panel-mode .tool-icon:hover:not(:disabled) {
  color: #fff;
  border-color: rgba(255, 255, 255, 0.28);
  background: rgba(255, 255, 255, 0.16);
}

.page.panel-mode .tool-icon.active {
  color: #c7c4ff;
  border-color: rgba(167, 163, 244, 0.6);
  background: rgba(129, 122, 238, 0.28);
}

.page.panel-mode .more-btn {
  border-color: transparent;
  background: transparent;
  color: #9a9eab;
}

.page.panel-mode .more-btn:hover:not(:disabled) {
  border-color: transparent;
  background: rgba(255, 255, 255, 0.12);
  color: #e9eaee;
}

.page.panel-mode .add-code-row {
  border-color: rgba(255, 255, 255, 0.18);
  color: #b4b8c4;
}

.page.panel-mode .add-code-row:hover {
  color: #c7c4ff;
  border-color: rgba(167, 163, 244, 0.6);
  background: rgba(129, 122, 238, 0.16);
}

.page.panel-mode .trade:hover {
  background: rgba(255, 255, 255, 0.05);
}

.page.panel-mode .side-toggle {
  background: rgba(255, 255, 255, 0.09);
}

.page.panel-mode .side-btn {
  color: #a9adba;
}

.page.panel-mode .side-btn:hover {
  color: #fff;
}

.page.panel-mode .side-btn.active-buy {
  background: rgba(240, 68, 56, 0.26);
  color: #ff9a92;
}

.page.panel-mode .side-btn.active-sell {
  background: rgba(18, 183, 106, 0.24);
  color: #5ee0a8;
}

.page.panel-mode .meta-btn {
  color: #9a9eab;
}

.page.panel-mode .meta-btn:hover,
.page.panel-mode .meta-btn.open {
  background: rgba(255, 255, 255, 0.1);
  color: #e9eaee;
}

.page.panel-mode .icon-btn {
  color: #8f93a0;
}

.page.panel-mode .icon-btn:hover {
  color: #ff9a92;
  background: rgba(240, 68, 56, 0.22);
}

.page.panel-mode .trade-meta {
  background: rgba(255, 255, 255, 0.06);
}

.page.panel-mode .spin-btn {
  color: #a9adba;
}

.page.panel-mode .spin-btn:hover:not(:disabled) {
  color: #c7c4ff;
  background: rgba(255, 255, 255, 0.12);
}

.page.panel-mode .spin-btn:disabled {
  color: rgba(255, 255, 255, 0.25);
}

.page.panel-mode .mode-prefix:hover {
  color: #c7c4ff;
  background: rgba(255, 255, 255, 0.12);
}

.page.panel-mode .cell-input :deep(.el-input__wrapper) {
  background: rgba(255, 255, 255, 0.09);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
}

.page.panel-mode .cell-input :deep(.el-input__wrapper:hover) {
  background: rgba(255, 255, 255, 0.13);
}

.page.panel-mode .cell-input :deep(.el-input__wrapper.is-focus) {
  background: rgba(255, 255, 255, 0.16);
  box-shadow: 0 0 0 1.5px #817aee inset;
}

.page.panel-mode .cell-input :deep(.el-input__inner),
.page.panel-mode :deep(.el-input__inner) {
  color: #f0f1f4;
}

.page.panel-mode :deep(.el-input__inner::placeholder) {
  color: #8f93a0;
}

.page.panel-mode :deep(.el-input__prefix-inner),
.page.panel-mode :deep(.el-input__suffix-inner) {
  color: #a9adba;
}

.page.panel-mode .code-input :deep(.el-input__wrapper) {
  background: transparent;
  box-shadow: none;
}

.page.panel-mode .code-input :deep(.el-input__wrapper:hover) {
  background: rgba(255, 255, 255, 0.09);
}

.page.panel-mode .code-input :deep(.el-input__wrapper.is-focus) {
  background: rgba(255, 255, 255, 0.14);
}

.page.panel-mode .meta-field :deep(.time-pick .el-input__wrapper),
.page.panel-mode .note-input :deep(.el-input__wrapper) {
  background: rgba(255, 255, 255, 0.09);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14) inset;
}

.page.panel-mode .meta-field :deep(.time-pick .el-input__wrapper.is-focus),
.page.panel-mode .note-input :deep(.el-input__wrapper.is-focus) {
  background: rgba(255, 255, 255, 0.16);
  box-shadow: 0 0 0 1.5px #817aee inset;
}

.page.panel-mode .suggest {
  background: #3a3a3e;
  border-color: rgba(255, 255, 255, 0.12);
  box-shadow: 0 16px 34px -12px rgba(0, 0, 0, 0.6);
}

.page.panel-mode .suggest-item.active {
  background: rgba(129, 122, 238, 0.3);
}

.page.panel-mode .chart-tabs :deep(.el-segmented) {
  --el-segmented-bg-color: rgba(255, 255, 255, 0.1);
  --el-segmented-color: #c9ccd6;
  --el-segmented-item-selected-color: #fff;
  --el-segmented-item-hover-color: #fff;
  --el-segmented-item-hover-bg-color: rgba(255, 255, 255, 0.12);
}
</style>
