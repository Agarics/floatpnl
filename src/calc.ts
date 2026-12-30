import Decimal from 'decimal.js'
import numeral from 'numeral'

// 高精度：除法保留 40 位有效数字，展示时再按四舍五入取位
Decimal.set({ precision: 40 })

export interface RecordItem {
  name: string
  // 保留原始数字串，避免经 Number 转换丢失精度（如超过 2^53 的整数、长小数）
  value: string
}

// 独立数字（前面不能紧贴字母数字或小数点，避免把 "5G" 里的 5 当成数值）
const NUM = /(?<![\w.])([-+]?(?:\d+\.?\d*|\.\d+))(?![\w.])/

function normalize(s: unknown): string {
  return String(s ?? '')
    .replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/g, c =>
      String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[．。]/g, '.')
    .replace(/[－−]/g, '-')
    .replace(/＋/g, '+')
    .replace(/\u3000/g, ' ')
}

// 解析「名称 + 数值」文本（用于迁移旧版 localStorage 记录）
export function parseRecords(text: string): RecordItem[] {
  const out: RecordItem[] = []
  let pending = ''
  for (const raw of normalize(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = NUM.exec(line)
    if (!m) { pending = line; continue }
    const inline = line.slice(0, m.index).replace(/[\s:：=,，]+$/g, '').trim()
    out.push({ name: inline || pending, value: m[1] })
    pending = ''
  }
  return out
}

export type Side = 'buy' | 'sell'
export type QtyMode = 'qty' | 'amount'

// 数量/金额输入：接受 12、12.34、.5、5. 这类写法（空、非法、负数、科学计数法返回 null）
export function parseQty(s: string): Decimal | null {
  const t = s.trim()
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(t)) return null
  try {
    const d = new Decimal(t)
    return d.isFinite() ? d : null
  } catch {
    return null
  }
}

export type TradeCalcResult =
  | { kind: 'ok'; diff: Decimal; pct: Decimal; amount: Decimal; cost: Decimal }
  | { kind: 'badbase' }
  | { kind: 'badqty' }

// 单笔做T盈亏（纯函数，便于单测）：
// 基准买入：基准价=买入价，实时价=卖出价；基准卖出：基准价=卖出价，实时价=买入回补价。
// qtyMode='qty'：输入值为两条腿共用的数量；'amount'：输入值为基准腿金额（基准买入=买入金额，基准卖出=卖出金额），按基准价折算为整数份（向下取整）。
// 盈亏金额 = 卖出金额 − 买入金额；收益率 = 盈亏金额 ÷ 买入金额；diff = 每份差额（卖出价 − 买入价）。
export function calcTrade(
  basePrice: string,
  baseSide: Side,
  livePrice: string,
  qtyValue: string,
  qtyMode: QtyMode,
): TradeCalcResult {
  let baseP: Decimal
  let liveP: Decimal
  try {
    baseP = new Decimal(basePrice.trim())
    liveP = new Decimal(livePrice.trim())
  } catch {
    return { kind: 'badbase' }
  }
  if (!baseP.isFinite() || !liveP.isFinite() || baseP.lte(0) || liveP.lte(0)) return { kind: 'badbase' }
  const val = parseQty(qtyValue)
  if (!val || val.lte(0)) return { kind: 'badqty' }
  const isBuyBase = baseSide === 'buy'
  const buyPrice = isBuyBase ? baseP : liveP
  const sellPrice = isBuyBase ? liveP : baseP
  let cost: Decimal
  let proceeds: Decimal
  if (qtyMode === 'amount') {
    // 金额折算份额向下取整为整数份，再按整数份计算两条腿金额
    const units = val.div(baseP).floor()
    if (units.lte(0)) return { kind: 'badqty' }
    cost = buyPrice.times(units)
    proceeds = sellPrice.times(units)
  } else {
    cost = buyPrice.times(val)
    proceeds = sellPrice.times(val)
  }
  const amount = proceeds.minus(cost)
  return { kind: 'ok', diff: sellPrice.minus(buyPrice), pct: amount.div(cost).times(100), amount, cost }
}

// 切换 数量↔金额：按基准价换算（数量→金额 ×基准价保留 2 位小数，金额→数量 ÷基准价并向下取整为整数份）
export function convertQtyValue(value: string, basePrice: string, to: QtyMode): string {
  let bp: Decimal
  try {
    bp = new Decimal(basePrice.trim())
  } catch {
    return ''
  }
  if (!bp.isFinite() || bp.lte(0)) return ''
  const cur = parseQty(value)
  if (!cur || cur.lte(0)) return ''
  if (to === 'qty') return cur.div(bp).floor().toFixed()
  return cur.times(bp).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed()
}

// 今日涨跌（相对昨收）：涨跌额 = 最新价 − 昨收；涨跌幅 = 涨跌额 ÷ 昨收 × 100
export function calcDayChange(price: string, prevClose: string): { diff: Decimal; pct: Decimal } | null {
  let p: Decimal
  let pc: Decimal
  try {
    p = new Decimal(price.trim())
    pc = new Decimal(prevClose.trim())
  } catch {
    return null
  }
  if (!p.isFinite() || !pc.isFinite() || pc.lte(0) || p.lt(0)) return null
  const diff = p.minus(pc)
  return { diff, pct: diff.div(pc).times(100) }
}

function round(v: Decimal, dp: number): Decimal {
  const r = v.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP)
  return r.isZero() ? new Decimal(0) : r
}

function formatRounded(r: Decimal, dp: number, fixed: boolean): string {
  // numeral 基于 JS number（约 15 位有效数字），超过 1e12 就可能丢尾数，此时用 Decimal 字符串分组
  if (r.abs().gte('1e12')) {
    const [int, frac] = (fixed ? r.toFixed(dp) : r.toFixed()).split('.')
    return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? `.${frac}` : '')
  }
  const pattern = fixed ? `0,0.${'0'.repeat(dp)}` : (dp ? `0,0.[${'0'.repeat(dp)}]` : '0,0')
  return numeral(r.toNumber()).format(pattern)
}

// 四舍五入（half-up）到 dp 位小数后用 numeral 格式化；fixed=false 时去掉末尾 0
export function formatDecimal(v: Decimal, dp: number, fixed = false): string {
  return formatRounded(round(v, dp), dp, fixed)
}

// 行情价展示：最多 6 位小数，去掉末尾 0、加千分位
export function formatPrice(price: string): string {
  try { return formatDecimal(new Decimal(price), 6) } catch { return price }
}

// 正数带 '+' 号，其余同 formatDecimal
export function formatSigned(v: Decimal, dp: number, fixed = false): string {
  const r = round(v, dp)
  return (r.gt(0) ? '+' : '') + formatRounded(r, dp, fixed)
}
