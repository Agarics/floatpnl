import { describe, expect, it } from 'vitest'
import { bumpNextId, rowsToGroups, rowsToHistory, toGroupRows, toHistoryRows } from './mapping'
import type { HistoryTrade } from '../history'

const trade = (id: number, over: Partial<{ date: string; baseSide: 'buy' | 'sell'; basePrice: string; qty: string; qtyMode: 'qty' | 'amount'; time: string; note: string }> = {}) => ({
  id, date: '2026-12-29', baseSide: 'buy' as const, basePrice: '0.727', qty: '100', qtyMode: 'qty' as const, time: '10:00', note: '', ...over,
})

describe('toGroupRows', () => {
  it('组 id 从 1 递增，交易 id 跨组连续，字段全量保留', () => {
    const groups = [
      { id: 101, code: '512480', trades: [trade(7, { qtyMode: 'amount', note: '早盘' }), trade(8, { baseSide: 'sell' })] },
      { id: 202, code: '515050', trades: [trade(9, { time: '14:30' })] },
    ]
    const { groupRows, tradeRows } = toGroupRows(groups)
    expect(groupRows).toEqual([{ id: 1, code: '512480' }, { id: 2, code: '515050' }])
    expect(tradeRows.map(r => [r.id, r.groupId])).toEqual([[1, 1], [2, 1], [3, 2]])
    expect(tradeRows[0]).toMatchObject({ qtyMode: 'amount', note: '早盘', date: '2026-12-29', basePrice: '0.727' })
    expect(tradeRows[1]).toMatchObject({ baseSide: 'sell' })
    expect(tradeRows[2]).toMatchObject({ time: '14:30' })
  })
})

describe('rowsToGroups', () => {
  it('按组顺序挂交易、忽略孤儿行，id 由 nextId 重新分配', () => {
    let n = 1
    const nextId = () => n++
    const groupRows = [{ id: 1, code: '512480' }, { id: 2, code: '515050' }]
    const tradeRows = [
      { id: 1, groupId: 1, date: '2026-12-29', baseSide: 'buy' as const, basePrice: '0.727', qty: '100', qtyMode: 'qty' as const, time: '10:00', note: '' },
      { id: 2, groupId: 2, date: '2026-12-29', baseSide: 'sell' as const, basePrice: '0.574', qty: '200', qtyMode: 'qty' as const, time: '', note: '' },
      { id: 3, groupId: 1, date: '2026-12-29', baseSide: 'buy' as const, basePrice: '0.700', qty: '1', qtyMode: 'amount' as const, time: '', note: 'x' },
      { id: 4, groupId: 99, date: '2026-12-29', baseSide: 'buy' as const, basePrice: '1', qty: '1', qtyMode: 'qty' as const, time: '', note: '' },
    ]
    const groups = rowsToGroups(groupRows, tradeRows, nextId)
    expect(groups.map(g => g.code)).toEqual(['512480', '515050'])
    expect(groups[0].trades.map(t => t.basePrice)).toEqual(['0.727', '0.700'])
    expect(groups[1].trades.map(t => t.qty)).toEqual(['200'])
    const ids = groups.flatMap(g => [g.id, ...g.trades.map(t => t.id)])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('空输入得到空数组', () => {
    expect(rowsToGroups([], [], () => 1)).toEqual([])
  })

  it('bumpNextId 让新分配的 id 不与载入的 id 重叠', () => {
    let n = 1
    const groups = rowsToGroups(
      [{ id: 1, code: '512480' }, { id: 2, code: '515050' }],
      [
        { id: 1, groupId: 1, date: '2026-12-29', baseSide: 'buy', basePrice: '1', qty: '1', qtyMode: 'qty', time: '', note: '' },
        { id: 2, groupId: 2, date: '2026-12-29', baseSide: 'buy', basePrice: '2', qty: '1', qtyMode: 'qty', time: '', note: '' },
      ],
      () => n++,
    )
    const allIds = groups.flatMap(g => [g.id, ...g.trades.map(t => t.id)])
    const next = bumpNextId(n, groups)
    expect(allIds).not.toContain(next)
    expect(next).toBe(Math.max(...allIds) + 1)
  })
})

describe('history mapping', () => {
  it('往返还原全部字段', () => {
    const history: HistoryTrade[] = [
      { date: '2026-12-28', code: '512480', name: '半导体ETF', baseSide: 'buy', basePrice: '0.72', qty: '1000', qtyMode: 'qty', time: '10:00', note: '早盘', price: '0.73' },
      { date: '2026-12-27', code: '00700', name: '腾讯控股', baseSide: 'sell', basePrice: '400', qty: '5000', qtyMode: 'amount', time: '', note: '', price: '395' },
    ]
    const rows = toHistoryRows(history)
    expect(rows.map(r => r.id)).toEqual([1, 2])
    expect(rowsToHistory(rows)).toEqual(history)
    expect(rowsToHistory([])).toEqual([])
  })
})
