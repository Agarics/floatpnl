import axios from 'axios'
import Decimal from 'decimal.js'

const http = axios.create({ timeout: 8000 })

export interface Quote {
  code: string      // 规范代码，如 sh512480
  name: string      // 证券简称
  price: string     // 最新价（原始十进制字符串，保持精度）
  prevClose: string // 昨收（用于计算今日涨跌；缺失时为空串）
  time: string      // 行情时间 HH:mm:ss
  day: string       // 行情日期 YYYY-MM-DD（用于归档时判断价格所属交易日）
}

// 用户输入的代码 → 腾讯行情代码；6 位数字自动判断沪/深/北，5 位数字按港股
export function normalizeCode(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, '')
  if (/^(sh|sz|bj)\d{6}$/.test(s) || /^hk\d{5}$/.test(s)) return s
  if (/^\d{6}$/.test(s)) {
    if (/^(4|8|92)/.test(s)) return 'bj' + s
    if (/^[569]/.test(s)) return 'sh' + s
    if (/^[0123]/.test(s)) return 'sz' + s
  }
  if (/^\d{5}$/.test(s)) return 'hk' + s
  return null
}

function toClock(raw: string): string {
  // A 股：20261228112248；港股：2026/12/28 11:07:39
  if (/^\d{14}$/.test(raw)) return `${raw.slice(8, 10)}:${raw.slice(10, 12)}:${raw.slice(12, 14)}`
  const m = /(\d{2}:\d{2}:\d{2})/.exec(raw)
  return m ? m[1] : ''
}

function toDay(raw: string): string {
  // A 股：20261228112248；港股：2026/12/28 11:07:39
  if (/^\d{14}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(raw.trim())
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''
}

// 解析腾讯行情返回：v_sh512480="1~名称~代码~现价~昨收~...~时间(30)~...~涨跌幅(32)~..."
export function parseTencentResponse(text: string): Record<string, Quote> {
  const out: Record<string, Quote> = {}
  const re = /v_([a-z]{2}\d+)="([^"]*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const parts = m[2].split('~')
    if (parts.length < 33) continue
    const price = parts[3]
    // 空串、'-'、0 均视为无行情（停牌 / 未找到）
    if (!/^\d+(\.\d+)?$/.test(price) || /^0+(\.0+)?$/.test(price)) continue
    const prev = parts[4]
    const prevClose = /^\d+(\.\d+)?$/.test(prev) && !/^0+(\.0+)?$/.test(prev) ? prev : ''
    out[m[1]] = {
      code: m[1],
      name: parts[1],
      price,
      prevClose,
      time: toClock(parts[30]),
      day: toDay(parts[30]),
    }
  }
  return out
}

// 是否处于交易时段（北京时间，周一至周五；不含节假日日历）：
// A股/北交所 09:15–11:30、13:00–15:00；港股 09:30–12:00、13:00–16:10（16:00–16:10 为收市竞价）
// 盘后固定价格交易按收盘价成交，价格不变，无需轮询
export function isTradingTime(codes: string[], now: Date = new Date()): boolean {
  if (!codes.length) return false
  const bj = new Date(now.getTime() + 8 * 3600 * 1000)
  const day = bj.getUTCDay()
  if (day === 0 || day === 6) return false
  const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  const hasCN = codes.some(c => !c.startsWith('hk'))
  const hasHK = codes.some(c => c.startsWith('hk'))
  // 区间结束分钟仍保持轮询（含该分钟整分钟）：抓整点后的最终收盘价；港股覆盖 16:00–16:10 收市竞价
  const inSession = (a: number, b: number, c: number, d: number) => (mins >= a && mins <= b) || (mins >= c && mins <= d)
  if (hasCN && inSession(9 * 60 + 15, 11 * 60 + 30, 13 * 60, 15 * 60)) return true
  if (hasHK && inSession(9 * 60 + 30, 12 * 60, 13 * 60, 16 * 60 + 10)) return true
  return false
}

export interface StockHit {
  code: string    // 用于录入的代码，如 512480 / 00700（配合 normalizeCode 自动识别市场）
  market: string  // sh / sz / bj / hk
  name: string
  type: string    // ETF / GP 等
}

const SEARCH_MARKETS = new Set(['sh', 'sz', 'bj', 'hk'])

// 解析腾讯 smartbox：v_hint="sh~512480~半导体ETF国联安~bdtetfgla~ETF^sz~159813~...^..."
export function parseSmartboxHint(raw: string): StockHit[] {
  if (!raw || raw === 'N') return []
  const out: StockHit[] = []
  for (const item of raw.split('^')) {
    const [market, code, name, , type] = item.split('~')
    if (!market || !code || !name || !SEARCH_MARKETS.has(market)) continue
    out.push({ code, market, name, type: type || '' })
  }
  return out
}

let searchSeq = 0

// 按名称/关键字搜索证券。接口无 CORS，用 <script> 方式加载（结果写入全局 v_hint）
export function searchStocks(query: string): Promise<StockHit[]> {
  const q = query.trim()
  if (!q) return Promise.resolve([])
  const seq = ++searchSeq
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    const win = window as unknown as { v_hint?: string }
    const finish = (fn: () => void) => {
      clearTimeout(timer)
      script.remove()
      if (seq === searchSeq) delete win.v_hint
      fn()
    }
    const timer = setTimeout(() => finish(() => reject(new Error('search timeout'))), 6000)
    script.onload = () => {
      const raw = win.v_hint
      finish(() => resolve(seq === searchSeq ? parseSmartboxHint(typeof raw === 'string' ? raw : '') : []))
    }
    script.onerror = () => finish(() => reject(new Error('search failed')))
    script.src = 'https://smartbox.gtimg.cn/s3/?v=2&t=all&q=' + encodeURIComponent(q)
    document.head.appendChild(script)
  })
}

export interface MinutePoint {
  t: string      // HHMM
  price: string  // 成交价（原始十进制字符串）
}

// 解析腾讯分时接口：data[code].data.data = ["0930 0.721 21083 1520084.00", ...]
export function parseMinuteData(json: unknown, code: string): MinutePoint[] {
  const node = (json as { data?: Record<string, { data?: { data?: unknown } }> } | null)?.data?.[code]?.data?.data
  if (!Array.isArray(node)) return []
  const out: MinutePoint[] = []
  for (const row of node) {
    if (typeof row !== 'string') continue
    const [t, price] = row.split(' ')
    if (!/^\d{4}$/.test(t ?? '') || !/^\d+(\.\d+)?$/.test(price ?? '')) continue
    out.push({ t: t!, price: price! })
  }
  return out
}

export interface KlineBar {
  date: string
  open: string
  close: string
  high: string
  low: string
  volume: string
}

export type KlinePeriod = 'day' | 'week' | 'year'
export type ChartPeriod = 'min' | KlinePeriod

// 解析腾讯 K 线接口：data[code].qfqday / day（港股无复权前缀）等，行格式 [日期, 开, 收, 高, 低, 量]
export function parseKlineData(json: unknown, code: string, period: 'day' | 'week' | 'month'): KlineBar[] {
  const node = (json as { data?: Record<string, Record<string, unknown>> } | null)?.data?.[code]
  if (!node) return []
  const raw = node[`qfq${period}`] ?? node[period] ?? node[`hfq${period}`]
  if (!Array.isArray(raw)) return []
  const out: KlineBar[] = []
  const num = /^\d+(\.\d+)?$/
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue
    const [date, open, close, high, low, volume] = row.map(String)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    if (![open, close, high, low].every(v => num.test(v))) continue
    out.push({ date, open, close, high, low, volume: num.test(volume) ? volume : '0' })
  }
  return out
}

// 月线聚合成年线：开=首月开，收=末月收，高=最高，低=最低，量=合计
export function aggregateYearly(months: KlineBar[]): KlineBar[] {
  const years: KlineBar[] = []
  const byYear = new Map<string, KlineBar[]>()
  for (const m of months) {
    const y = m.date.slice(0, 4)
    const arr = byYear.get(y)
    if (arr) arr.push(m)
    else byYear.set(y, [m])
  }
  for (const [, arr] of byYear) {
    let high = arr[0]
    let low = arr[0]
    let volume = 0
    for (const b of arr) {
      if (Number(b.high) > Number(high.high)) high = b
      if (Number(b.low) < Number(low.low)) low = b
      volume += Number(b.volume)
    }
    years.push({
      date: arr[arr.length - 1].date,
      open: arr[0].open,
      close: arr[arr.length - 1].close,
      high: high.high,
      low: low.low,
      volume: String(volume),
    })
  }
  return years
}

// 拉取 K 线（日/周/年），年线由月线聚合
export async function fetchKline(code: string, period: KlinePeriod): Promise<KlineBar[]> {
  const p = period === 'year' ? 'month' : period
  const count = p === 'month' ? 320 : 160
  const { data } = await http.get('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get', {
    params: { param: `${code},${p},,,${count},qfq` },
  })
  const bars = parseKlineData(data, code, p)
  return period === 'year' ? aggregateYearly(bars) : bars
}

// 拉取当日分时数据（code 为规范化代码，如 sh512480 / hk00700）
export async function fetchIntraday(code: string): Promise<MinutePoint[]> {
  const { data } = await http.get('https://web.ifzq.gtimg.cn/appstock/app/minute/query', {
    params: { code },
  })
  return parseMinuteData(data, code)
}

export async function fetchQuotes(codes: string[]): Promise<Record<string, Quote>> {
  if (!codes.length) return {}
  // 腾讯接口返回 GBK 编码文本：按二进制取回再解码
  const { data } = await http.get<ArrayBuffer>('https://qt.gtimg.cn/q=' + codes.join(','), {
    responseType: 'arraybuffer',
  })
  return parseTencentResponse(new TextDecoder('gbk').decode(data))
}

export interface MarketOverview {
  amount: string          // 当日两市累计成交额（元）
  prevAmount: string | null // 上一交易日同一时间两市累计成交额（元）
  up: number
  flat: number
  down: number
}

interface IndexDay {
  amount: string
  prevAmount: string | null
  up: number
  flat: number
  down: number
}

// 腾讯 5 日分时：data[code].data = [{ data: ["HHMM 价 累计量 累计额", ...] }, ...]（首日今日，次日上一交易日）
// qt.zhishu = ['', '', 上涨, 平盘, 下跌, ...]
function parseIndexDay(json: unknown, code: string): IndexDay | null {
  const node = (json as { data?: Record<string, { data?: unknown; qt?: { zhishu?: unknown } }> } | null)?.data?.[code]
  if (!node) return null
  const days = Array.isArray(node.data) ? node.data as { data?: unknown }[] : []
  const rows = (raw: unknown): [string, string][] => {
    if (!Array.isArray(raw)) return []
    const out: [string, string][] = []
    for (const r of raw) {
      if (typeof r !== 'string') continue
      const [t, , , amount] = r.split(' ')
      if (/^\d{4}$/.test(t ?? '') && /^\d+(\.\d+)?$/.test(amount ?? '')) out.push([t!, amount!])
    }
    return out
  }
  const today = rows(days[0]?.data)
  if (!today.length) return null
  const [time, amount] = today[today.length - 1]
  const prev = rows(days[1]?.data).filter(([t]) => t <= time)
  const z = node.qt?.zhishu
  const [up, flat, down] = Array.isArray(z) ? z.slice(2, 5).map(Number) : []
  if (![up, flat, down].every(n => Number.isFinite(n))) return null
  return { amount, prevAmount: prev.length ? prev[prev.length - 1][1] : null, up: up!, flat: flat!, down: down! }
}

export function parseMarketOverview(sh: unknown, sz: unknown): MarketOverview | null {
  const a = parseIndexDay(sh, 'sh000001')
  const b = parseIndexDay(sz, 'sz399001')
  if (!a || !b) return null
  return {
    amount: new Decimal(a.amount).plus(b.amount).toFixed(),
    prevAmount: a.prevAmount && b.prevAmount ? new Decimal(a.prevAmount).plus(b.prevAmount).toFixed() : null,
    up: a.up + b.up,
    flat: a.flat + b.flat,
    down: a.down + b.down,
  }
}

export async function fetchMarketOverview(): Promise<MarketOverview | null> {
  const url = 'https://web.ifzq.gtimg.cn/appstock/app/day/query'
  const [sh, sz] = await Promise.all([
    http.get(url, { params: { code: 'sh000001' } }),
    http.get(url, { params: { code: 'sz399001' } }),
  ])
  return parseMarketOverview(sh.data, sz.data)
}
