import { describe, expect, it } from 'vitest'
import { archiveOldTrades, archivePrice, localDate, parseHistoryList, shiftDate } from './history'

const trade = (date: string, over: Partial<{ baseSide: 'buy' | 'sell'; basePrice: string; qty: string; time: string; note: string }> = {}) => ({
  date, baseSide: 'buy' as const, basePrice: '0.72', qty: '100', qtyMode: 'qty' as const, time: '10:00', note: '', ...over,
})

describe('日期工具', () => {
  it('localDate / shiftDate 按本地日期计算并跨月', () => {
    expect(localDate(new Date(2026, 11, 29, 23, 50))).toBe('2026-12-29')
    expect(shiftDate(-1, new Date(2026, 11, 29))).toBe('2026-12-28')
    expect(shiftDate(-1, new Date(2026, 0, 1))).toBe('2025-12-31')
  })
})

describe('archivePrice', () => {
  it('行情日期与交易日一致用最新价；否则用昨收；无昨收退回最新价', () => {
    const q = { price: '0.718', prevClose: '0.728', day: '2026-12-29' }
    expect(archivePrice(q, '2026-12-29')).toBe('0.718')
    expect(archivePrice(q, '2026-12-28')).toBe('0.728')
    expect(archivePrice({ ...q, prevClose: '' }, '2026-12-28')).toBe('0.718')
    expect(archivePrice(undefined, '2026-12-28')).toBe('')
  })
})

describe('archiveOldTrades', () => {
  it('仅归档早于今天的交易，保留分组与当天交易', () => {
    const groups = [
      { id: 1, code: '512480', trades: [trade('2026-12-28', { baseSide: 'sell', basePrice: '0.727', qty: '1000', note: '早盘' }), trade('2026-12-29')] },
      { id: 2, code: '515050', trades: [trade('2026-12-28')] },
    ]
    const q = { price: '0.718', prevClose: '0.728', day: '2026-12-29' }
    const r = archiveOldTrades(groups, '2026-12-29', () => q, code => (code === '512480' ? '半导体ETF国联安' : '通信ETF华夏'))
    expect(r.groups.map(g => [g.id, g.code, g.trades.length])).toEqual([[1, '512480', 1], [2, '515050', 0]])
    expect(r.groups[0].trades[0].date).toBe('2026-12-29')
    expect(r.archived).toEqual([
      { date: '2026-12-28', code: '512480', name: '半导体ETF国联安', baseSide: 'sell', basePrice: '0.727', qty: '1000', qtyMode: 'qty', time: '10:00', note: '早盘', price: '0.728' },
      { date: '2026-12-28', code: '515050', name: '通信ETF华夏', baseSide: 'buy', basePrice: '0.72', qty: '100', qtyMode: 'qty', time: '10:00', note: '', price: '0.728' },
    ])
  })

  it('再次调用不会重复归档；无旧交易时原样返回', () => {
    const groups = [{ id: 1, code: '512480', trades: [trade('2026-12-29')] }]
    const r1 = archiveOldTrades(groups, '2026-12-29', () => undefined, () => '')
    expect(r1.archived).toEqual([])
    expect(r1.groups[0]).toBe(groups[0])
    const r2 = archiveOldTrades([{ id: 1, code: '512480', trades: [trade('2026-12-28')] }], '2026-12-29', () => undefined, () => '')
    expect(r2.archived[0].price).toBe('')
    const r3 = archiveOldTrades(r2.groups, '2026-12-29', () => undefined, () => '')
    expect(r3.archived).toEqual([])
  })
})

describe('parseHistoryList', () => {
  it('解析历史数组并补默认值，非数组返回空', () => {
    expect(parseHistoryList(null)).toEqual([])
    expect(parseHistoryList([{ date: '2026-12-28', code: '512480', baseSide: 'sell', basePrice: '0.727', price: '0.718' }])).toEqual([
      { date: '2026-12-28', code: '512480', name: '', baseSide: 'sell', basePrice: '0.727', qty: '1', qtyMode: 'qty', time: '', note: '', price: '0.718' },
    ])
  })
})
