import type { QtyMode, Side } from './calc'

export interface TradeLike {
  date: string
  baseSide: Side
  basePrice: string
  qty: string
  qtyMode: QtyMode
  time: string
  note: string
}

export interface GroupLike {
  code: string
  trades: TradeLike[]
}

export interface PriceInfo {
  price: string
  prevClose: string
  day: string
}

export interface HistoryTrade {
  date: string
  code: string
  name: string
  baseSide: Side
  basePrice: string
  qty: string
  qtyMode: QtyMode
  time: string
  note: string
  price: string
}

// 本地日期 YYYY-MM-DD
export function localDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function shiftDate(days: number, from: Date = new Date()): string {
  return localDate(new Date(from.getFullYear(), from.getMonth(), from.getDate() + days))
}

// 归档参考价：行情日期与交易日相同取最新价；否则取昨收（上一交易日收盘），再退回最新价
export function archivePrice(q: PriceInfo | undefined, date: string): string {
  if (!q) return ''
  if (q.day === date) return q.price
  if (q.prevClose) return q.prevClose
  return q.price
}

// 把早于 today 的交易移出分组，生成历史快照（分组/代码保留）
export function archiveOldTrades<T extends GroupLike>(
  groups: T[],
  today: string,
  priceOf: (code: string) => PriceInfo | undefined,
  nameOf: (code: string) => string,
): { groups: T[]; archived: HistoryTrade[] } {
  const archived: HistoryTrade[] = []
  const next = groups.map(g => {
    const old = g.trades.filter(t => t.date && t.date < today)
    if (!old.length) return g
    const q = priceOf(g.code)
    for (const t of old) {
      archived.push({
        date: t.date,
        code: g.code,
        name: nameOf(g.code),
        baseSide: t.baseSide,
        basePrice: t.basePrice,
        qty: t.qty,
        qtyMode: t.qtyMode,
        time: t.time,
        note: t.note,
        price: archivePrice(q, t.date),
      })
    }
    return { ...g, trades: g.trades.filter(t => !(t.date && t.date < today)) }
  })
  return { groups: next, archived }
}

// 解析 localStorage/旧数据里的历史记录数组（过滤非法字段并补默认值）
export function parseHistoryList(raw: unknown): HistoryTrade[] {
  if (!Array.isArray(raw)) return []
  const asSide = (v: unknown): Side => (v === 'sell' ? 'sell' : 'buy')
  return raw.map((h: Record<string, unknown>) => ({
    date: String(h?.date ?? ''),
    code: String(h?.code ?? ''),
    name: String(h?.name ?? ''),
    baseSide: asSide(h?.baseSide),
    basePrice: String(h?.basePrice ?? ''),
    qty: typeof h?.qty === 'string' ? h.qty : '1',
    qtyMode: h?.qtyMode === 'amount' ? 'amount' as const : 'qty' as const,
    time: String(h?.time ?? ''),
    note: String(h?.note ?? ''),
    price: String(h?.price ?? ''),
  }))
}
