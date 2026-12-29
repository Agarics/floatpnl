import { describe, expect, it } from 'vitest'
import { buildDayMarkers, buildTradeMarkers } from './chartMarkers'

function makeSlots(hk = false) {
  const slots = new Map<string, number>()
  const lunchS = hk ? 12 * 60 : 11 * 60 + 30
  const close = hk ? 16 * 60 : 15 * 60
  let i = 0
  for (let m = 9 * 60 + 30; m <= lunchS; m++) {
    slots.set(`${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`, i++)
  }
  for (let m = 13 * 60; m <= close; m++) {
    slots.set(`${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`, i++)
  }
  return slots
}

describe('buildTradeMarkers', () => {
  it('把当天买卖交易映射到分时槽位', () => {
    const slots = makeSlots()
    const markers = buildTradeMarkers([
      { side: 'buy', time: '09:30', price: '0.727' },
      { side: 'sell', time: '14:55', price: '0.740' },
    ], false, slots)
    expect(markers).toHaveLength(2)
    expect(markers[0]).toMatchObject({ slot: 0, time: '09:30', side: 'buy', price: 0.727 })
    expect(markers[1]).toMatchObject({ time: '14:55', side: 'sell', price: 0.74 })
  })

  it('忽略午休、盘外、格式错误或价格非法的交易', () => {
    const slots = makeSlots()
    const markers = buildTradeMarkers([
      { side: 'buy', time: '12:00', price: '1' },
      { side: 'buy', time: '15:01', price: '1' },
      { side: 'buy', time: '', price: '1' },
      { side: 'buy', time: '10:00', price: '' },
      { side: 'buy', time: '10:00', price: '0' },
    ], false, slots)
    expect(markers).toEqual([])
  })

  it('港股支持 12:00 午休前与 16:00 收盘', () => {
    const slots = makeSlots(true)
    const markers = buildTradeMarkers([
      { side: 'sell', time: '12:00', price: '5.1' },
      { side: 'buy', time: '16:00', price: '5.0' },
    ], true, slots)
    expect(markers.map(m => m.time)).toEqual(['12:00', '16:00'])
  })
})

describe('buildDayMarkers', () => {
  it('按天聚合 B / S / T，忽略不在 K 线日期内的交易', () => {
    const dates = new Set(['2026-12-25', '2026-12-26', '2026-12-29'])
    const markers = buildDayMarkers([
      { date: '2026-12-25', side: 'buy' },
      { date: '2026-12-26', side: 'sell' },
      { date: '2026-12-29', side: 'buy' },
      { date: '2026-12-29', side: 'sell' },
      { date: '2026-12-29', side: 'buy' },
      { date: '2026-12-24', side: 'buy' },
    ], dates)
    expect(markers).toEqual([
      { date: '2026-12-25', kind: 'B' },
      { date: '2026-12-26', kind: 'S' },
      { date: '2026-12-29', kind: 'T' },
    ])
  })
})
