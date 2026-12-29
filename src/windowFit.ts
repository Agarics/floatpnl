export interface WindowFitInput {
  naturalH: number
  maxH: number
  groupsScrollH: number
  extra?: number
  dialogH?: number
  historyVisible?: boolean
}

// 计算窗口高度；内容超高时限制列表高度并内部滚动，顶部工具栏和底部按钮保持可见
export function computeWindowFit(i: WindowFitInput): { windowH: number; groupsMaxH: number } {
  const desired = i.historyVisible
    ? Math.max(i.naturalH, i.dialogH ?? 0)
    : i.naturalH + (i.extra ?? 0)
  let groupsMaxH = 0
  if (i.groupsScrollH > 0 && desired > i.maxH) {
    const overflow = desired - i.maxH
    groupsMaxH = Math.max(80, i.groupsScrollH - overflow)
    if (groupsMaxH >= i.groupsScrollH) groupsMaxH = 0
  }
  const effective = groupsMaxH > 0 ? desired - (i.groupsScrollH - groupsMaxH) : desired
  return { windowH: Math.min(effective, i.maxH), groupsMaxH }
}
