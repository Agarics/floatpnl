import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import type { AsyncRemoteCallback } from 'drizzle-orm/sqlite-proxy'
import { DDL, groups as groupsTable, history as historyTable, trades as tradesTable } from './schema'
import { rowsToGroups, rowsToHistory, toGroupRows, toHistoryRows, type Group, type GroupRow, type HistoryRow, type TradeRow } from './mapping'
import type { HistoryTrade } from '../history'

export type SqlExecutor = AsyncRemoteCallback

export interface Store {
  init(fallback: () => { groups: Group[]; history: HistoryTrade[] }): Promise<{ groups: Group[]; history: HistoryTrade[] }>
  saveGroups(groups: Group[]): Promise<void>
  saveHistory(history: HistoryTrade[]): Promise<void>
  readGroups(): Promise<Group[]>
  readHistory(): Promise<HistoryTrade[]>
}

export function createStore(exec: SqlExecutor): Store {
  const db = drizzle(exec)
  // 桌面端 plugin-sql 每条语句各自从连接池取连接，事务的正确性依赖所有读写都经由本队列串行发出
  let chain: Promise<unknown> = Promise.resolve()
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const p = chain.then(task)
    chain = p.catch(e => console.error('本地数据库写入失败', e))
    return p
  }

  return {
    async init(fallback) {
      for (const stmt of DDL) await db.run(sql.raw(stmt))
      // user_version 记录是否已初始化过：清空全部数据后重启也不会重新迁移旧 localStorage
      const ver = await exec('PRAGMA user_version', [], 'all')
      const version = Number(ver.rows?.[0]?.[0] ?? 0)
      const groupRows = await db.select().from(groupsTable).orderBy(groupsTable.id)
      const tradeRows = await db.select().from(tradesTable).orderBy(tradesTable.id)
      const historyRows = await db.select().from(historyTable).orderBy(historyTable.id)

      if (version < 1) {
        if (!groupRows.length && !tradeRows.length && !historyRows.length) {
          const data = fallback()
          const rows = toGroupRows(data.groups)
          const hRows = toHistoryRows(data.history)
          await db.transaction(async tx => {
            if (rows.groupRows.length) await tx.insert(groupsTable).values(rows.groupRows as GroupRow[])
            if (rows.tradeRows.length) await tx.insert(tradesTable).values(rows.tradeRows as TradeRow[])
            if (hRows.length) await tx.insert(historyTable).values(hRows as HistoryRow[])
            await tx.run(sql.raw('PRAGMA user_version = 1'))
          })
          return data
        }
        await db.run(sql.raw('PRAGMA user_version = 1'))
      }

      let n = 1
      const nextId = () => n++
      return {
        groups: rowsToGroups(groupRows as GroupRow[], tradeRows as unknown as TradeRow[], nextId),
        history: rowsToHistory(historyRows as unknown as HistoryRow[]),
      }
    },

    saveGroups(groups) {
      return enqueue(async () => {
        const { groupRows, tradeRows } = toGroupRows(groups)
        await db.transaction(async tx => {
          await tx.delete(tradesTable)
          await tx.delete(groupsTable)
          if (groupRows.length) await tx.insert(groupsTable).values(groupRows as GroupRow[])
          if (tradeRows.length) await tx.insert(tradesTable).values(tradeRows as TradeRow[])
        })
      })
    },

    saveHistory(history) {
      return enqueue(async () => {
        const rows = toHistoryRows(history)
        await db.transaction(async tx => {
          await tx.delete(historyTable)
          if (rows.length) await tx.insert(historyTable).values(rows as HistoryRow[])
        })
      })
    },

    async readGroups() {
      const groupRows = await db.select().from(groupsTable).orderBy(groupsTable.id)
      const tradeRows = await db.select().from(tradesTable).orderBy(tradesTable.id)
      let n = 1
      return rowsToGroups(groupRows as GroupRow[], tradeRows as unknown as TradeRow[], () => n++)
    },

    async readHistory() {
      const rows = await db.select().from(historyTable).orderBy(historyTable.id)
      return rowsToHistory(rows as unknown as HistoryRow[])
    },
  }
}
