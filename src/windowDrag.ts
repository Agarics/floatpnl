import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow, LogicalPosition } from '@tauri-apps/api/window'

// 桌面端自己实现窗口拖动：Tauri 内置 startDragging 依赖当前鼠标事件，在 WebView 异步调用时经常无效。
// 用 pointer 事件记录屏幕坐标，再通过 setPosition 移动窗口，避免依赖原生标题栏。
// 只有带 data-drag-region 的空白区域可拖；按钮/输入框不触发。
type DragState = { id: number; sx: number; sy: number; wx: number; wy: number; raf: number; tx: number; ty: number }
let dragState: DragState | null = null

export async function onDragPointerDown(e: PointerEvent) {
  if (!isTauri() || e.button !== 0 || dragState) return
  const target = e.target as HTMLElement | null
  if (!target || target.closest('button, a, input, textarea, select, .el-dropdown, .el-popper')) return
  if (!target.closest('[data-drag-region]')) return
  e.preventDefault()
  try {
    const win = getCurrentWindow()
    const [pos, scale] = await Promise.all([win.outerPosition(), win.scaleFactor()])
    dragState = {
      id: e.pointerId, sx: e.screenX, sy: e.screenY,
      wx: pos.x / scale, wy: pos.y / scale, raf: 0, tx: 0, ty: 0,
    }
    window.addEventListener('pointermove', onDragPointerMove)
    window.addEventListener('pointerup', onDragPointerEnd)
    window.addEventListener('pointercancel', onDragPointerEnd)
  } catch { /* 忽略 */ }
}

function onDragPointerMove(e: PointerEvent) {
  if (!dragState || e.pointerId !== dragState.id) return
  dragState.tx = Math.round(dragState.wx + (e.screenX - dragState.sx))
  dragState.ty = Math.round(dragState.wy + (e.screenY - dragState.sy))
  if (dragState.raf) return
  dragState.raf = requestAnimationFrame(async () => {
    const st = dragState
    if (!st) return
    st.raf = 0
    try { await getCurrentWindow().setPosition(new LogicalPosition(st.tx, st.ty)) } catch { /* 忽略 */ }
  })
}

function onDragPointerEnd(e: PointerEvent) {
  if (!dragState || e.pointerId !== dragState.id) return
  if (dragState.raf) cancelAnimationFrame(dragState.raf)
  dragState = null
  window.removeEventListener('pointermove', onDragPointerMove)
  window.removeEventListener('pointerup', onDragPointerEnd)
  window.removeEventListener('pointercancel', onDragPointerEnd)
}
