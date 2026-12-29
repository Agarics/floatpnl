export interface ChartTrade {
  side: string
  time: string
  price: string
}

export interface TradeMarker {
  slot: number
  time: string
  side: 'buy' | 'sell'
  price: number
  rawPrice: string
}

export interface DayTrade {
  date: string
  side: string
}

export interface DayMarker {
  date: string
  kind: 'B' | 'S' | 'T'
}

// 日线按天聚合：只买 = B，只卖 = S，同一天既有买又有卖 = T（做 T）
export function buildDayMarkers(trades: DayTrade[], barDates: Set<string>): DayMarker[] {
  const byDate = new Map<string, { buy: boolean; sell: boolean }>()
  for (const t of trades) {
    if (!barDates.has(t.date)) continue
    const e = byDate.get(t.date) ?? { buy: false, sell: false }
    if (t.side === 'sell') e.sell = true
    else e.buy = true
    byDate.set(t.date, e)
  }
  return [...byDate.entries()].map(([date, e]) => ({
    date,
    kind: e.buy && e.sell ? 'T' : e.buy ? 'B' : 'S',
  }))
}

// 把当日交易按时间落到分时图横轴槽位；时段外、时间或价格无效的交易忽略
export function buildTradeMarkers(trades: ChartTrade[], hk: boolean, slots: Map<string, number>): TradeMarker[] {
  const out: TradeMarker[] = []
  const lunchS = hk ? 12 * 60 : 11 * 60 + 30
  const open = 9 * 60 + 30
  const close = hk ? 16 * 60 : 15 * 60
  for (const t of trades) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t.time.trim())
    if (!m) continue
    const mins = Number(m[1]) * 60 + Number(m[2])
    if (mins < open || mins > close || (mins > lunchS && mins < 13 * 60)) continue
    const hh = String(Math.floor(mins / 60)).padStart(2, '0')
    const mm = String(mins % 60).padStart(2, '0')
    const slot = slots.get(`${hh}${mm}`)
    if (slot === undefined) continue
    const price = Number(t.price)
    if (!Number.isFinite(price) || price <= 0) continue
    out.push({
      slot,
      time: `${hh}:${mm}`,
      side: t.side === 'sell' ? 'sell' : 'buy',
      price,
      rawPrice: t.price,
    })
  }
  return out
}
