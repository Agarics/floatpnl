import type { QtyMode, Side } from '../calc'
import type { HistoryTrade } from '../history'

export interface Trade {
  id: number
  date: string
  baseSide: Side
  basePrice: string
  qty: string
  qtyMode: QtyMode
  time: string
  note: string
}

export interface Group {
  id: number
  code: string
  trades: Trade[]
}

export interface GroupRow {
  id: number
  code: string
}

export interface TradeRow {
  id: number
  groupId: number
  date: string
  baseSide: Side
  basePrice: string
  qty: string
  qtyMode: QtyMode
  time: string
  note: string
}

export interface HistoryRow {
  id: number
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

export function toGroupRows(groups: Group[]): { groupRows: GroupRow[]; tradeRows: TradeRow[] } {
  const groupRows: GroupRow[] = []
  const tradeRows: TradeRow[] = []
  let tradeId = 1
  groups.forEach((g, gi) => {
    const groupId = gi + 1
    groupRows.push({ id: groupId, code: g.code })
    for (const t of g.trades) {
      tradeRows.push({
        id: tradeId++, groupId,
        date: t.date, baseSide: t.baseSide, basePrice: t.basePrice, qty: t.qty,
        qtyMode: t.qtyMode, time: t.time, note: t.note,
      })
    }
  })
  return { groupRows, tradeRows }
}

export function rowsToGroups(groupRows: GroupRow[], tradeRows: TradeRow[], nextId: () => number): Group[] {
  const byGroup = new Map<number, TradeRow[]>()
  for (const r of tradeRows) {
    const list = byGroup.get(r.groupId)
    if (list) list.push(r)
    else byGroup.set(r.groupId, [r])
  }
  return groupRows.map(g => ({
    id: nextId(),
    code: g.code,
    trades: (byGroup.get(g.id) ?? []).map(t => ({
      id: nextId(),
      date: t.date, baseSide: t.baseSide, basePrice: t.basePrice, qty: t.qty,
      qtyMode: t.qtyMode, time: t.time, note: t.note,
    })),
  }))
}

export function bumpNextId(current: number, groups: Group[]): number {
  let max = current - 1
  for (const g of groups) {
    if (g.id > max) max = g.id
    for (const t of g.trades) if (t.id > max) max = t.id
  }
  return max + 1
}

export function toHistoryRows(history: HistoryTrade[]): HistoryRow[] {
  return history.map((h, i) => ({
    id: i + 1,
    date: h.date, code: h.code, name: h.name, baseSide: h.baseSide, basePrice: h.basePrice,
    qty: h.qty, qtyMode: h.qtyMode, time: h.time, note: h.note, price: h.price,
  }))
}

export function rowsToHistory(rows: HistoryRow[]): HistoryTrade[] {
  return rows.map(({ id: _id, ...h }) => h)
}
