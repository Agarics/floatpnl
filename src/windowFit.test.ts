import { describe, expect, it } from 'vitest'
import { computeWindowFit } from './windowFit'

describe('computeWindowFit', () => {
  it('内容未超高时窗口贴合内容，不限制列表', () => {
    expect(computeWindowFit({ naturalH: 400, maxH: 900, groupsScrollH: 200 }))
      .toEqual({ windowH: 400, groupsMaxH: 0 })
  })

  it('长列表打开图表时压缩列表，窗口封顶并给图表留出位置', () => {
    const res = computeWindowFit({ naturalH: 1600, maxH: 1000, groupsScrollH: 1200 })
    expect(res.windowH).toBe(1000)
    expect(res.groupsMaxH).toBe(600)
    expect(res.windowH - res.groupsMaxH).toBe(400)
  })

  it('长列表未打开图表时同样内部滚动，保持顶部和底部可见', () => {
    const res = computeWindowFit({ naturalH: 1600, maxH: 1000, groupsScrollH: 1200 })
    expect(res.windowH).toBe(1000)
    expect(res.groupsMaxH).toBe(600)
  })

  it('列表至少保留 80px 可视高度', () => {
    const res = computeWindowFit({ naturalH: 2500, maxH: 450, groupsScrollH: 2100 })
    expect(res.groupsMaxH).toBe(80)
  })
})
