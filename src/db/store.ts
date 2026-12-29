import type { AsyncRemoteCallback } from 'drizzle-orm/sqlite-proxy'
import { DDL } from './schema'
import { rowsToGroups, rowsToHistory, type Group, type GroupRow, type HistoryRow, type TradeRow } from './mapping'
import type { HistoryTrade } from '../history'

export type SqlExecutor = AsyncRemoteCallback

export interface Store {
  init(fallback: () => { groups: Group[]; history: HistoryTrade[] }): Promise<{ groups: Group[]; history: HistoryTrade[] }>
  saveGroups(groups: Group[]): Promise<void>
  saveHistory(history: HistoryTrade[]): Promise<void>
  readGroups(): Promise<Group[]>
  readHistory(): Promise<HistoryTrade[]>
}

const GROUPS_KEY = 'groups'
const HISTORY_KEY = 'history'

const parseState = <T>(raw: string | null): T | null => {
  if (raw === null) return null
  try {
    const v = JSON.parse(raw)
    return v == null ? null : v as T
  } catch {
    return null
  }
}

export function createStore(exec: SqlExecutor): Store {
  // 桌面端 plugin-sql 每条语句都可能拿到连接池里的不同连接，多语句事务会串到别的连接上：
  // 轻则读到旧数据，重则连接残留未结束的事务，之后所有写入都失败。所以写操作全部压缩成单条
  // 原子语句（state 表整段 JSON 覆盖），窗口内仍用队列串行，保证本窗口写后读的顺序。
  let chain: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const p = chain.then(task)
    chain = p.catch(e => console.error('本地数据库写入失败', e))
    return p
  }

  const readState = async (key: string): Promise<string | null> => {
    const res = await exec('SELECT value FROM state WHERE key = ?', [key], 'all')
    const row = (res.rows as unknown[][])?.[0]
    return row && row[0] != null ? String(row[0]) : null
  }

  const writeState = (key: string, value: string) =>
    exec(
      'INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value],
      'run',
    )

  const readJson = async <T>(key: string): Promise<T | null> =>
    parseState<T>(await readState(key))

  // 旧版表数据一次性迁移
  const legacyGroups = async (): Promise<Group[] | null> => {
    const gRes = await exec('SELECT id, code FROM groups ORDER BY id', [], 'all')
    if (!gRes.rows?.length) return null
    const tRes = await exec(
      'SELECT id, group_id, date, base_side, base_price, qty, qty_mode, time, note FROM trades ORDER BY id',
      [],
      'all',
    )
    const groupRows: GroupRow[] = (gRes.rows as unknown[][]).map(r => ({ id: Number(r[0]), code: String(r[1] ?? '') }))
    const tradeRows: TradeRow[] = (tRes.rows as unknown[][]).map(r => ({
      id: Number(r[0]),
      groupId: Number(r[1]),
      date: String(r[2]),
      baseSide: r[3] as TradeRow['baseSide'],
      basePrice: String(r[4]),
      qty: String(r[5]),
      qtyMode: r[6] as TradeRow['qtyMode'],
      time: String(r[7]),
      note: String(r[8]),
    }))
    let n = 1
    return rowsToGroups(groupRows, tradeRows, () => n++)
  }

  const legacyHistory = async (): Promise<HistoryTrade[] | null> => {
    const hRes = await exec(
      'SELECT id, date, code, name, base_side, base_price, qty, qty_mode, time, note, price FROM history ORDER BY id',
      [],
      'all',
    )
    if (!hRes.rows?.length) return null
    const rows: HistoryRow[] = (hRes.rows as unknown[][]).map(r => ({
      id: Number(r[0]),
      date: String(r[1]),
      code: String(r[2]),
      name: String(r[3]),
      baseSide: r[4] as HistoryRow['baseSide'],
      basePrice: String(r[5]),
      qty: String(r[6]),
      qtyMode: r[7] as HistoryRow['qtyMode'],
      time: String(r[8]),
      note: String(r[9]),
      price: String(r[10]),
    }))
    return rowsToHistory(rows)
  }

  return {
    async init(fallback) {
      for (const stmt of DDL) await exec(stmt, [], 'run')
      let rawGroups = await readState(GROUPS_KEY)
      let rawHistory = await readState(HISTORY_KEY)
      if (rawGroups === null || rawHistory === null) {
        // 旧版用 PRAGMA user_version 记录已初始化过：清空全部数据后重启也不能重新迁移旧 localStorage
        const ver = await exec('PRAGMA user_version', [], 'all')
        const version = Number((ver.rows as unknown[][])?.[0]?.[0] ?? 0)
        let fb: { groups: Group[]; history: HistoryTrade[] } | null = null
        const getFallback = () => (fb ??= fallback())
        if (rawGroups === null) {
          const legacy = await legacyGroups()
          rawGroups = JSON.stringify(legacy ?? (version < 1 ? getFallback().groups : []))
        }
        if (rawHistory === null) {
          const legacy = await legacyHistory()
          rawHistory = JSON.stringify(legacy ?? (version < 1 ? getFallback().history : []))
        }
        await writeState(GROUPS_KEY, rawGroups)
        await writeState(HISTORY_KEY, rawHistory)
        if (version < 1) await exec('PRAGMA user_version = 1', [], 'run')
      }
      const groups = parseState<Group[]>(rawGroups)
      const history = parseState<HistoryTrade[]>(rawHistory)
      return {
        groups: Array.isArray(groups) ? groups : [],
        history: Array.isArray(history) ? history : [],
      }
    },

    saveGroups(groups) {
      return enqueue(async () => { await writeState(GROUPS_KEY, JSON.stringify(groups)) })
    },

    saveHistory(history) {
      return enqueue(async () => { await writeState(HISTORY_KEY, JSON.stringify(history)) })
    },

    readGroups() {
      return enqueue(async () => {
        const v = await readJson<Group[]>(GROUPS_KEY)
        return Array.isArray(v) ? v : []
      })
    },

    readHistory() {
      return enqueue(async () => {
        const v = await readJson<HistoryTrade[]>(HISTORY_KEY)
        return Array.isArray(v) ? v : []
      })
    },
  }
}
