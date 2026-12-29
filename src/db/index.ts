import { isTauri } from '@tauri-apps/api/core'
import type { AsyncRemoteCallback } from 'drizzle-orm/sqlite-proxy'
import { createStore, type SqlExecutor } from './store'
import type { Group } from './mapping'
import type { HistoryTrade } from '../history'

let store: ReturnType<typeof createStore> | null = null
let ready = false

async function createTauriExecutor(): Promise<SqlExecutor> {
  const Database = (await import('@tauri-apps/plugin-sql')).default
  const db = await Database.load('sqlite:floatpnl.db')
  return async (sql, params, method) => {
    if (method === 'run') {
      await db.execute(sql, params)
      return { rows: [] }
    }
    const rows = (await db.select<Record<string, unknown>[]>(sql, params)).map(r => Object.values(r))
    return { rows: method === 'get' ? (rows[0] ?? []) : rows }
  }
}

async function createWebExecutor(): Promise<SqlExecutor> {
  // OPFS 的同步访问句柄只能在 Worker 里用，sqlite-wasm 的 SAH pool VFS 因此跑在独立 worker 中
  const worker = new Worker(new URL('./sqlite-worker.ts', import.meta.url), { type: 'module' })
  let seq = 0
  let failed: Error | null = null
  const pending = new Map<number, { resolve: (rows: unknown[]) => void; reject: (e: Error) => void }>()
  worker.onmessage = (e: MessageEvent) => {
    const { id, rows, error } = e.data as { id: number; rows?: unknown[]; error?: string }
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    if (error) p.reject(new Error(error))
    else p.resolve(rows ?? [])
  }
  worker.onerror = (e) => {
    failed = new Error(e.message || 'sqlite worker error')
    for (const p of pending.values()) p.reject(failed)
    pending.clear()
    worker.terminate()
  }
  return (sql, params, method) => {
    if (failed) return Promise.reject(failed)
    return new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve: rows => resolve({ rows }), reject })
      worker.postMessage({ id, sql, params, method })
    })
  }
}

export async function initDb(fallback: () => { groups: Group[]; history: HistoryTrade[] }): Promise<{ groups: Group[]; history: HistoryTrade[] }> {
  if (!store) {
    store = createStore(isTauri() ? await createTauriExecutor() : await createWebExecutor())
  }
  const data = await store.init(fallback)
  ready = true
  return data
}

export function saveGroups(groups: Group[]): Promise<void> {
  if (!ready || !store) return Promise.resolve()
  return store.saveGroups(groups)
}

export function saveHistory(history: HistoryTrade[]): Promise<void> {
  if (!ready || !store) return Promise.resolve()
  return store.saveHistory(history)
}

export async function readGroups(): Promise<Group[]> {
  if (!ready || !store) return []
  return store.readGroups()
}

export async function readHistory(): Promise<HistoryTrade[]> {
  if (!ready || !store) return []
  return store.readHistory()
}
