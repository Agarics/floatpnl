import type { ChartTrade, DayTrade } from './chartMarkers'

export interface ChartPayload {
  code: string
  raw: string
  name: string
  codeText: string
  price: string
  prevClose: string
  dayText: string
  dayTrend: 'up' | 'down' | 'flat' | ''
  hk: boolean
  dark: boolean
  trades: ChartTrade[]
  dayTrades: DayTrade[]
}
