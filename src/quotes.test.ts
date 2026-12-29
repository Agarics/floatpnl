import { describe, expect, it } from 'vitest'
import { aggregateYearly, isTradingTime, normalizeCode, parseKlineData, parseMarketOverview, parseMinuteData, parseSmartboxHint, parseTencentResponse } from './quotes'

describe('normalizeCode', () => {
  it('6 位数字自动识别沪 / 深 / 北交所', () => {
    expect(normalizeCode('512480')).toBe('sh512480')
    expect(normalizeCode('600519')).toBe('sh600519')
    expect(normalizeCode('000001')).toBe('sz000001')
    expect(normalizeCode('159915')).toBe('sz159915')
    expect(normalizeCode('300750')).toBe('sz300750')
    expect(normalizeCode('830799')).toBe('bj830799')
    expect(normalizeCode('920001')).toBe('bj920001')
  })

  it('5 位数字视为港股，支持显式前缀与大小写、空格', () => {
    expect(normalizeCode('00700')).toBe('hk00700')
    expect(normalizeCode('SH512480')).toBe('sh512480')
    expect(normalizeCode(' hk00700 ')).toBe('hk00700')
    expect(normalizeCode('sz 159915')).toBe('sz159915')
    expect(normalizeCode('bj830799')).toBe('bj830799')
  })

  it('非法输入返回 null', () => {
    expect(normalizeCode('')).toBeNull()
    expect(normalizeCode('abc')).toBeNull()
    expect(normalizeCode('5124')).toBeNull()
    expect(normalizeCode('sh51248')).toBeNull()
  })
})

describe('isTradingTime（北京时间，2026-12-28 为周一）', () => {
  const at = (h: number, m: number, dayOffset = 0) => new Date(Date.UTC(2026, 11, 28 + dayOffset, h - 8, m))
  const cn = ['sh512480']
  const hk = ['hk00700']

  it('A股：09:15–11:30、13:00–15:30（含盘后固定价格交易及收盘缓冲）', () => {
    expect(isTradingTime(cn, at(9, 14))).toBe(false)
    expect(isTradingTime(cn, at(9, 15))).toBe(true)
    expect(isTradingTime(cn, at(11, 29))).toBe(true)
    expect(isTradingTime(cn, at(11, 30))).toBe(true)
    expect(isTradingTime(cn, at(11, 31))).toBe(false)
    expect(isTradingTime(cn, at(12, 30))).toBe(false)
    expect(isTradingTime(cn, at(13, 0))).toBe(true)
    expect(isTradingTime(cn, at(14, 59))).toBe(true)
    expect(isTradingTime(cn, at(15, 0))).toBe(true)
    expect(isTradingTime(cn, at(15, 5))).toBe(true)
    expect(isTradingTime(cn, at(15, 29))).toBe(true)
    expect(isTradingTime(cn, at(15, 30))).toBe(true)
    expect(isTradingTime(cn, at(15, 31))).toBe(false)
  })

  it('港股：09:30–12:00、13:00–16:10（收市竞价结束后再缓冲）', () => {
    expect(isTradingTime(hk, at(9, 20))).toBe(false)
    expect(isTradingTime(hk, at(9, 30))).toBe(true)
    expect(isTradingTime(hk, at(12, 0))).toBe(true)
    expect(isTradingTime(hk, at(12, 1))).toBe(false)
    expect(isTradingTime(hk, at(15, 30))).toBe(true)
    expect(isTradingTime(hk, at(16, 0))).toBe(true)
    expect(isTradingTime(hk, at(16, 10))).toBe(true)
    expect(isTradingTime(hk, at(16, 11))).toBe(false)
  })

  it('混合持仓：任一市场开市即算交易时段', () => {
    expect(isTradingTime([...cn, ...hk], at(15, 30))).toBe(true)
    expect(isTradingTime([...cn, ...hk], at(15, 31))).toBe(true) // A股盘后结束，港股仍在交易
    expect(isTradingTime([...cn, ...hk], at(16, 11))).toBe(false) // 两边都收盘
    expect(isTradingTime([...cn, ...hk], at(11, 45))).toBe(true) // 港股上午到 12:00
    expect(isTradingTime([...cn, ...hk], at(12, 5))).toBe(false) // 两边都午休
  })

  it('周末与空列表不拉行情', () => {
    expect(isTradingTime(cn, at(10, 0, 5))).toBe(false) // 周六
    expect(isTradingTime(cn, at(10, 0, 6))).toBe(false) // 周日
    expect(isTradingTime([], at(10, 0))).toBe(false)
  })
})

describe('parseSmartboxHint', () => {
  it('解析名称搜索返回，只保留支持的市场（沪/深/北/港）', () => {
    const raw = 'sh~512480~半导体ETF国联安~bdtetfgla~ETF^sz~159813~半导体ETF鹏华~bdtetfph~ETF^us~nbxg.n~5g下一世代~5gxydlj~GP^hk~03193~南方中证5g~nfzz5g~GP^jj~008087~华夏中证5G联接C~hxzz~KJ';
    expect(parseSmartboxHint(raw)).toEqual([
      { code: '512480', market: 'sh', name: '半导体ETF国联安', type: 'ETF' },
      { code: '159813', market: 'sz', name: '半导体ETF鹏华', type: 'ETF' },
      { code: '03193', market: 'hk', name: '南方中证5g', type: 'GP' },
    ]);
  });

  it('无匹配（N）或空串返回空数组', () => {
    expect(parseSmartboxHint('N')).toEqual([]);
    expect(parseSmartboxHint('')).toEqual([]);
  });

  it('返回的代码能被 normalizeCode 正确识别', () => {
    const hits = parseSmartboxHint('sh~512480~半导体ETF国联安~bdtetfgla~ETF^hk~03193~南方中证5g~nfzz5g~GP');
    expect(hits.map(h => normalizeCode(h.code))).toEqual(['sh512480', 'hk03193']);
  });
});

describe('parseMinuteData', () => {
  it('解析分时行：时间 HHMM + 成交价，忽略非法行', () => {
    const json = { data: { sh512480: { data: { data: ['0930 0.721 21083 1520084.00', '0931 0.723 144251 10404742.00', 'bad', '0932 -1 1 1', '0933'] } } } }
    expect(parseMinuteData(json, 'sh512480')).toEqual([
      { t: '0930', price: '0.721' },
      { t: '0931', price: '0.723' },
    ])
  })

  it('缺数据或结构异常返回空数组', () => {
    expect(parseMinuteData(null, 'sh512480')).toEqual([])
    expect(parseMinuteData({}, 'sh512480')).toEqual([])
    expect(parseMinuteData({ data: {} }, 'sh512480')).toEqual([])
  })
})

describe('parseKlineData / aggregateYearly', () => {
  it('解析 A 股复权 K 线（qfqday），兼容港股无前缀 key', () => {
    const cn = { data: { sh512480: { qfqday: [['2026-12-28', '0.720', '0.718', '0.725', '0.715', '12345.000'], ['bad'], ['2026-12-29', '0.721', '0.726', '0.730', '0.720', '20000']] } } }
    expect(parseKlineData(cn, 'sh512480', 'day')).toEqual([
      { date: '2026-12-28', open: '0.720', close: '0.718', high: '0.725', low: '0.715', volume: '12345.000' },
      { date: '2026-12-29', open: '0.721', close: '0.726', high: '0.730', low: '0.720', volume: '20000' },
    ])
    const hk = { data: { hk00700: { week: [['2026-12-25', '350', '352', '355', '348', '1000']] } } }
    expect(parseKlineData(hk, 'hk00700', 'week')[0].close).toBe('352')
    expect(parseKlineData({}, 'sh512480', 'day')).toEqual([])
  })

  it('月线聚合为年线：首月开、末月收、区间高低、成交量求和', () => {
    const months = [
      { date: '2025-11-28', open: '0.60', close: '0.65', high: '0.66', low: '0.59', volume: '100' },
      { date: '2025-12-31', open: '0.65', close: '0.70', high: '0.72', low: '0.64', volume: '200' },
      { date: '2026-01-30', open: '0.71', close: '0.68', high: '0.75', low: '0.66', volume: '300' },
      { date: '2026-02-27', open: '0.68', close: '0.80', high: '0.82', low: '0.67', volume: '400' },
    ]
    expect(aggregateYearly(months)).toEqual([
      { date: '2025-12-31', open: '0.60', close: '0.70', high: '0.72', low: '0.59', volume: '300' },
      { date: '2026-02-27', open: '0.71', close: '0.80', high: '0.82', low: '0.66', volume: '700' },
    ])
    expect(aggregateYearly([])).toEqual([])
  })
})

describe('parseTencentResponse', () => {
  const line = 'v_sh512480="1~半导体ETF国联安~512480~0.727~0.728~0.723~7302609~3773151~3529437~0.726~31518~0.725~82123~0.724~60578~0.723~75004~0.722~28843~0.727~1647~0.728~86823~0.729~101091~0.730~113416~0.731~66266~~20261228112248~-0.001~-0.14~0.734~0.714~0.727/7302609/527502276~";'

  it('解析名称、现价、行情时间', () => {
    expect(parseTencentResponse(line)).toEqual({
      sh512480: { code: 'sh512480', name: '半导体ETF国联安', price: '0.727', prevClose: '0.728', time: '11:22:48', day: '2026-12-28' },
    })
  })

  it('解析港股带斜杠的时间格式', () => {
    const hk = 'v_hk00700="100~腾讯控股~00700~352.000~359.000~358.000~6355121.0~0~0~352.000~0~0~0~0~0~0~0~0~0~352.000~0~0~0~0~0~0~0~0~0~6355121.0~2026/12/28 11:07:39~-7.000~-1.95~359.000~351.200~352.000~";'
    expect(parseTencentResponse(hk).hk00700).toEqual({
      code: 'hk00700', name: '腾讯控股', price: '352.000', prevClose: '359.000', time: '11:07:39', day: '2026-12-28',
    })
  })

  it('忽略无匹配、空串、零价和格式不完整的记录', () => {
    expect(parseTencentResponse('v_pv_none_match="1";')).toEqual({})
    expect(parseTencentResponse('v_sh999999="";')).toEqual({})
    expect(parseTencentResponse('v_bj830799="62~艾融软件~830799~0.000~34.28~0.00";')).toEqual({})
  })
})

describe('parseMarketOverview', () => {
  const mk = (code: string, rows: string[], z: string[]) => ({
    data: { [code]: { data: [{ date: '20261229', data: rows }, { date: '20261228', data: [
      '0930 1 1 100.00', '1000 1 1 400.00', '1500 1 1 900.00',
    ] }], qt: { zhishu: z } } },
  })

  it('汇总两市当日成交额、上一日同一时间成交额差与涨跌家数', () => {
    const sh = mk('sh000001', ['0930 1 1 100.00', '1000 1 1 300.00'], ['', '', '800', '50', '1200'])
    const sz = mk('sz399001', ['0930 1 1 100.00', '1000 1 1 600.00'], ['', '', '1500', '60', '1400'])
    expect(parseMarketOverview(sh, sz)).toEqual({
      amount: '900',
      prevAmount: '800', // 两市上一日 1000 时点均为 400
      up: 2300,
      flat: 110,
      down: 2600,
    })
  })

  it('缺少 zhishu、当日无成交或结构异常返回 null', () => {
    const ok = mk('sh000001', ['0930 1 1 100'], ['', '', '1', '1', '1'])
    expect(parseMarketOverview(null, ok)).toBeNull()
    expect(parseMarketOverview(ok, mk('sz399001', [], ['', '', '1', '1', '1']))).toBeNull()
    expect(parseMarketOverview(ok, mk('sz399001', ['0930 1 1 100'], []))).toBeNull()
    expect(parseMarketOverview({}, {})).toBeNull()
  })
})
