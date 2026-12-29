import sqlite3InitModule, { type SqlValue } from '@sqlite.org/sqlite-wasm'

declare const self: {
  onmessage: ((e: MessageEvent) => void) | null
  postMessage(msg: unknown): void
}

const ready = (async () => {
  const sqlite3 = await sqlite3InitModule()
  const pool = await sqlite3.installOpfsSAHPoolVfs({})
  return new pool.OpfsSAHPoolDb('/floatpnl.db')
})()

self.onmessage = async (e: MessageEvent) => {
  const { id, sql, params, method } = e.data as { id: number; sql: string; params: unknown[]; method: string }
  try {
    const db = await ready
    const bind = params as SqlValue[]
    if (method === 'run') {
      if (bind.length) db.exec({ sql, bind })
      else db.exec(sql)
      self.postMessage({ id, rows: [] })
    } else {
      const raw = bind.length
        ? db.exec({ sql, bind, rowMode: 'array', returnValue: 'resultRows' })
        : db.exec({ sql, rowMode: 'array', returnValue: 'resultRows' })
      const rows = raw as unknown as unknown[][]
      self.postMessage({ id, rows: method === 'get' ? (rows[0] ?? []) : rows })
    }
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) })
  }
}
