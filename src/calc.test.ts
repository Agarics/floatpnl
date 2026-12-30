import Decimal from 'decimal.js'
import { describe, expect, it } from 'vitest'
import { calcDayChange, calcTrade, convertQtyValue, formatDecimal, formatPrice, formatSigned, parseQty, parseRecords } from './calc'

describe('parseRecords', () => {
  it('解析名称、数值分行（原始格式）与空行', () => {
    expect(parseRecords('半\n0.727\n\n5G\n0.574')).toEqual([
      { name: '半', value: '0.727' },
      { name: '5G', value: '0.574' },
    ])
  })

  it('解析同行、全角冒号、无空格、全角数字字母', () => {
    expect(parseRecords('半 0.75\n5G：0.60\n半0.75\n５Ｇ ０.６')).toEqual([
      { name: '半', value: '0.75' },
      { name: '5G', value: '0.60' },
      { name: '半', value: '0.75' },
      { name: '5G', value: '0.6' },
    ])
  })

  it('不把 "5G" 里的 5 当成数值', () => {
    expect(parseRecords('5G')).toEqual([])
  })

  it('只有数字时无名称', () => {
    expect(parseRecords('0.75\n0.60')).toEqual([
      { name: '', value: '0.75' },
      { name: '', value: '0.60' },
    ])
  })

  it('保留原始数字串，不丢精度', () => {
    expect(parseRecords('半 9007199254740993')[0].value).toBe('9007199254740993')
  })
})

describe('parseQty', () => {
  it('解析非负十进制数，支持 .5 和 5. 写法', () => {
    expect(parseQty('1000')!.toFixed()).toBe('1000')
    expect(parseQty(' 1.5 ')!.toFixed()).toBe('1.5')
    expect(parseQty('.5')!.toFixed()).toBe('0.5')
    expect(parseQty('5.')!.toFixed()).toBe('5')
    expect(parseQty('0')!.toFixed()).toBe('0')
  })

  it('空、非法、负数、科学计数法返回 null', () => {
    expect(parseQty('')).toBeNull()
    expect(parseQty('.')).toBeNull()
    expect(parseQty('abc')).toBeNull()
    expect(parseQty('-1')).toBeNull()
    expect(parseQty('1.2.3')).toBeNull()
    expect(parseQty('1e3')).toBeNull()
  })
})

describe('calcTrade（单笔做T）', () => {
  it('基准买入 × 数量模式：基准价是买入价，实时价是卖出价', () => {
    const r = calcTrade('0.72', 'buy', '0.718', '1000', 'qty')
    expect(r.kind).toBe('ok')
    if (r.kind !== 'ok') return
    expect(r.diff.toFixed()).toBe('-0.002')
    expect(r.amount.toFixed()).toBe('-2')
    expect(r.cost.toFixed()).toBe('720')
    expect(formatSigned(r.pct, 2, true)).toBe('-0.28')
  })

  it('基准卖出 × 数量模式：基准价是卖出价，实时价是买入价', () => {
    const r = calcTrade('0.727', 'sell', '0.718', '1000', 'qty')
    expect(r.kind).toBe('ok')
    if (r.kind !== 'ok') return
    expect(r.diff.toFixed()).toBe('0.009')
    expect(r.amount.toFixed()).toBe('9')
    expect(r.cost.toFixed()).toBe('718')
    expect(formatSigned(r.pct, 2, true)).toBe('+1.25')
  })

  it('基准买入 × 金额模式：输入为买入金额，按基准买入价折算数量', () => {
    const r = calcTrade('0.727', 'buy', '0.718', '727', 'amount')
    expect(r.kind).toBe('ok')
    if (r.kind !== 'ok') return
    expect(r.cost.toFixed()).toBe('727')       // 买入金额就是输入值
    expect(r.amount.toFixed()).toBe('-9')      // 727/0.727=1000 份 × 0.718 = 718
    expect(formatSigned(r.pct, 2, true)).toBe('-1.24')
  })

  it('基准卖出 × 金额模式：输入为卖出金额，按基准卖出价折算数量', () => {
    const r = calcTrade('0.727', 'sell', '0.718', '727', 'amount')
    expect(r.kind).toBe('ok')
    if (r.kind !== 'ok') return
    expect(r.amount.toFixed()).toBe('9')
    expect(r.cost.toFixed()).toBe('718')
    expect(formatSigned(r.pct, 2, true)).toBe('+1.25')
  })

  it('金额模式折算数量向下取整为整数份', () => {
    const r = calcTrade('0.727', 'buy', '0.724', '40000', 'amount')
    expect(r.kind).toBe('ok')
    if (r.kind !== 'ok') return
    expect(r.cost.toFixed()).toBe('39999.54') // 55020 份 × 0.727
    expect(r.amount.toFixed()).toBe('-165.06') // 55020 份 × (0.724-0.727)
    const small = calcTrade('0.727', 'buy', '0.724', '0.5', 'amount')
    expect(small).toEqual({ kind: 'badqty' }) // 不足 1 份
  })

  it('基准价为 0 或负数时无论方向/模式都返回 badbase（不再出现 NaN/Infinity）', () => {
    for (const side of ['buy', 'sell'] as const) {
      for (const mode of ['qty', 'amount'] as const) {
        expect(calcTrade('0', side, '0.718', '1000', mode)).toEqual({ kind: 'badbase' })
        expect(calcTrade('-0.727', side, '0.718', '1000', mode)).toEqual({ kind: 'badbase' })
        expect(calcTrade('abc', side, '0.718', '1000', mode)).toEqual({ kind: 'badbase' })
      }
    }
    expect(calcTrade('0.727', 'buy', '0', '1000', 'qty')).toEqual({ kind: 'badbase' })
    expect(calcTrade('0.727', 'sell', '0', '1000', 'amount')).toEqual({ kind: 'badbase' })
  })

  it('数量/金额为空、0、非法时返回 badqty；.5 可正常参与计算', () => {
    expect(calcTrade('0.727', 'buy', '0.718', '', 'qty')).toEqual({ kind: 'badqty' })
    expect(calcTrade('0.727', 'buy', '0.718', '0', 'qty')).toEqual({ kind: 'badqty' })
    expect(calcTrade('0.727', 'sell', '0.718', '0', 'amount')).toEqual({ kind: 'badqty' })
    expect(calcTrade('0.727', 'buy', '0.718', '1.2.3', 'qty')).toEqual({ kind: 'badqty' })
    const r = calcTrade('1', 'buy', '0.5', '.5', 'qty')
    expect(r.kind).toBe('ok')
    if (r.kind === 'ok') expect(r.amount.toFixed()).toBe('-0.25')
  })

  it('十进制精确：0.3 买、0.1 卖（数量 1）差额为 -0.2 而非浮点尾差', () => {
    const r = calcTrade('0.3', 'buy', '0.1', '1', 'qty')
    expect(r.kind).toBe('ok')
    if (r.kind === 'ok') expect(r.diff.toFixed()).toBe('-0.2')
  })
})

describe('convertQtyValue（数量↔金额换算）', () => {
  it('数量→金额 ×基准价；金额→数量 ÷基准价', () => {
    expect(convertQtyValue('1', '0.727', 'amount')).toBe('0.73')
    expect(convertQtyValue('1000', '0.727', 'amount')).toBe('727')
    expect(convertQtyValue('727', '0.727', 'qty')).toBe('1000')
    expect(convertQtyValue('.5', '2', 'amount')).toBe('1')
  })

  it('金额→数量向下取整为整数份', () => {
    const amount = convertQtyValue('1000', '0.727', 'amount')
    expect(amount).toBe('727')
    expect(convertQtyValue(amount, '0.727', 'qty')).toBe('1000')
    expect(convertQtyValue('100', '0.727', 'qty')).toBe('137') // 137.55… 向下取整
    expect(convertQtyValue('40000', '0.727', 'qty')).toBe('55020')
  })

  it('数量→金额保留 2 位小数', () => {
    expect(convertQtyValue('27624', '0.72391', 'amount')).toBe('19997.29')
    expect(convertQtyValue('3', '0.333', 'amount')).toBe('1')
  })

  it('基准价无效、数量为空/0/非法时返回空串', () => {
    expect(convertQtyValue('100', '', 'amount')).toBe('')
    expect(convertQtyValue('100', '0', 'amount')).toBe('')
    expect(convertQtyValue('100', '-1', 'amount')).toBe('')
    expect(convertQtyValue('', '0.727', 'amount')).toBe('')
    expect(convertQtyValue('0', '0.727', 'amount')).toBe('')
    expect(convertQtyValue('abc', '0.727', 'amount')).toBe('')
  })
})

describe('calcDayChange（今日涨跌，相对昨收）', () => {
  it('涨跌额 = 最新价 − 昨收，涨跌幅 = 涨跌额 ÷ 昨收', () => {
    const up = calcDayChange('0.727', '0.700')!
    expect(up.diff.toFixed()).toBe('0.027')
    expect(formatSigned(up.pct, 2, true)).toBe('+3.86')
    const down = calcDayChange('0.727', '0.728')!
    expect(down.diff.toFixed()).toBe('-0.001')
    expect(formatSigned(down.pct, 2, true)).toBe('-0.14')
    const flat = calcDayChange('0.727', '0.727')!
    expect(flat.diff.isZero()).toBe(true)
    expect(formatSigned(flat.pct, 2, true)).toBe('0.00')
  })

  it('昨收缺失/为 0/非法，或最新价非法时返回 null', () => {
    expect(calcDayChange('0.727', '')).toBeNull()
    expect(calcDayChange('0.727', '0')).toBeNull()
    expect(calcDayChange('0.727', 'abc')).toBeNull()
    expect(calcDayChange('', '0.728')).toBeNull()
    expect(calcDayChange('-0.727', '0.728')).toBeNull()
  })
})

describe('format', () => {
  it('四舍五入 half-up，不受二进制浮点影响', () => {
    expect(formatDecimal(new Decimal('1.005'), 2, true)).toBe('1.01')
    expect(formatSigned(new Decimal('0.005'), 2, true)).toBe('+0.01')
  })

  it('去掉末尾 0、保留整数 0、千分位、负零归零', () => {
    expect(formatDecimal(new Decimal('1234.5000'), 2)).toBe('1,234.5')
    expect(formatDecimal(new Decimal('100'), 2)).toBe('100')
    expect(formatSigned(new Decimal('-0.0000001'), 6)).toBe('0')
    expect(formatDecimal(new Decimal('0.0000001'), 6)).toBe('0')
    expect(formatSigned(new Decimal('0.75'), 2, true)).toBe('+0.75')
  })

  it('numeral 千分位格式化，超大数回退 Decimal 不丢位', () => {
    expect(formatDecimal(new Decimal('1234567.891'), 6)).toBe('1,234,567.891')
    expect(formatSigned(new Decimal('1234.5'), 2, true)).toBe('+1,234.50')
    expect(formatDecimal(new Decimal('9007199254740995'), 0)).toBe('9,007,199,254,740,995')
    // 1e12 以上直接走 Decimal 字符串分组，不经 JS number，15 位以上小数不丢
    expect(formatDecimal(new Decimal('999999999999999.9'), 2)).toBe('999,999,999,999,999.9')
  })

  it('行情价展示：去掉末尾 0、保留有效小数、千分位', () => {
    expect(formatPrice('0.727')).toBe('0.727')
    expect(formatPrice('352.000')).toBe('352')
    expect(formatPrice('1525.57')).toBe('1,525.57')
    expect(formatPrice('1.23456')).toBe('1.23456')
  })
})
