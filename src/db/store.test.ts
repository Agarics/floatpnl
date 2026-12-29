import { describe, expect, it } from 'vitest'
import type { AsyncRemoteCallback } from 'drizzle-orm/sqlite-proxy'
import { createStore } from './store'
import type { Group } from './mapping'
import type { HistoryTrade } from '../history'

const fsMod = 'node:fs'
const osMod = 'node:os'
const pathMod = 'node:path'
const fs = await import(/* @vite-ignore */ fsMod) as { mkdtempSync(p: string): string; rmSync(p: string, o: { recursive: boolean; force: boolean }): void }
const os = await import(/* @vite-ignore */ osMod) as { tmpdir(): string }
const path = await import(/* @vite-ignore */ pathMod) as { join(...p: string[]): string; dirname(p: string): string }

interface RawDb { exec(sql: string): void; prepare(sql: string): { run(...p: unknown[]): unknown; all(...p: unknown[]): unknown }; close?(): void }
const nodeSqlite = 'node:sqlite'
const sqliteMod = await import(/* @vite-ignore */ nodeSqlite).catch(() => null) as { DatabaseSync: new (path: string) => RawDb } | null

const sampleGroups = (): Group[] => [
  { id: 1, code: '512480', trades: [
    { id: 2, date: '2026-12-29', baseSide: 'buy', basePrice: '0.727', qty: '100', qtyMode: 'qty', time: '10:00', note: '' },
    { id: 3, date: '2026-12-29', baseSide: 'sell', basePrice: '0.730', qty: '5000', qtyMode: 'amount', time: '14:30', note: '冲高' },
  ] },
  { id: 4, code: '515050', trades: [
    { id: 5, date: '2026-12-29', baseSide: 'buy', basePrice: '0.574', qty: '200', qtyMode: 'qty', time: '', note: '' },
  ] },
]

const sampleHistory = (): HistoryTrade[] => [
  { date: '2026-12-28', code: '512480', name: '半导体ETF', baseSide: 'buy', basePrice: '0.72', qty: '1000', qtyMode: 'qty', time: '10:00', note: '早盘', price: '0.73' },
]

const stripIds = (groups: Group[]) => groups.map(g => ({ code: g.code, trades: g.trades.map(({ id: _id, ...t }) => t) }))

function makeExec() {
  const { DatabaseSync } = sqliteMod!
  const raw = new DatabaseSync(':memory:')
  const events: string[] = []
  let inTx = false
  let violations = 0
  const exec: AsyncRemoteCallback = async (sql, params, method) => {
    await Promise.resolve()
    const upper = sql.trim().toUpperCase()
    if (upper === 'BEGIN') {
      events.push('BEGIN')
      if (inTx) violations++
      inTx = true
      raw.exec(sql)
      return { rows: [] }
    }
    if (upper === 'COMMIT' || upper === 'ROLLBACK') {
      events.push(upper)
      if (!inTx) violations++
      inTx = false
      raw.exec(sql)
      return { rows: [] }
    }
    const stmt = raw.prepare(sql)
    if (method === 'run') {
      stmt.run(...params)
      return { rows: [] }
    }
    const rows = (stmt.all(...params) as Record<string, unknown>[]).map(r => Object.values(r))
    return { rows: method === 'get' ? (rows[0] ?? []) : rows }
  }
  return { exec, events, violations: () => violations, raw }
}

describe('createStore', () => {
  it.skipIf(!sqliteMod)('空库时调用 fallback 并落库，第二次 init 直接读库不再迁移', async () => {
    const { exec } = makeExec()
    const fallback = () => ({ groups: sampleGroups(), history: sampleHistory() })
    const first = await createStore(exec).init(fallback)
    expect(stripIds(first.groups)).toEqual(stripIds(sampleGroups()))
    expect(first.history).toEqual(sampleHistory())

    const second = await createStore(exec).init(() => { throw new Error('不应再次迁移') })
    expect(stripIds(second.groups)).toEqual(stripIds(sampleGroups()))
    expect(second.history).toEqual(sampleHistory())
  })

  it.skipIf(!sqliteMod)('库中已有数据时不调用 fallback、不覆盖', async () => {
    const { exec } = makeExec()
    const store = createStore(exec)
    const a = [{ id: 1, code: 'AAA', trades: [sampleGroups()[0].trades[0]] }]
    await store.init(() => ({ groups: a, history: [] }))
    let called = false
    const res = await store.init(() => { called = true; return { groups: sampleGroups(), history: sampleHistory() } })
    expect(called).toBe(false)
    expect(stripIds(res.groups)).toEqual(stripIds(a))
    expect(res.history).toEqual([])
  })

  it('读取失败时 init 抛错，不调用 fallback', async () => {
    const exec: AsyncRemoteCallback = async () => { throw new Error('boom') }
    let called = false
    await expect(createStore(exec).init(() => { called = true; return { groups: [], history: [] } })).rejects.toThrow()
    expect(called).toBe(false)
  })

  it.skipIf(!sqliteMod)('连续保存串行执行，最终为最后一次状态', async () => {
    const { exec, violations } = makeExec()
    let inFlight = 0
    let maxInFlight = 0
    const serialExec: AsyncRemoteCallback = async (sql, params, method) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        await Promise.resolve()
        return await exec(sql, params, method)
      } finally {
        inFlight--
      }
    }
    const store = createStore(serialExec)
    await store.init(() => ({ groups: [], history: [] }))
    maxInFlight = 0
    const mk = (code: string): Group[] => [{ id: 1, code, trades: [sampleGroups()[0].trades[0]] }]
    await Promise.all([store.saveGroups(mk('S1')), store.saveGroups(mk('S2')), store.saveGroups(mk('S3')), store.saveHistory(sampleHistory())])
    expect(violations()).toBe(0)
    expect(maxInFlight).toBe(1)
    const res = await store.init(() => { throw new Error('库非空') })
    expect(res.groups.map(g => g.code)).toEqual(['S3'])
    expect(res.history).toEqual(sampleHistory())
  })

  it.skipIf(!sqliteMod)('连接池每条语句落到不同连接时保存、删除、读取仍正确', async () => {
    const { DatabaseSync } = sqliteMod!
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'floatpnl-test-')), 'pool.db')
    const conns = [new DatabaseSync(file), new DatabaseSync(file)]
    let turn = 0
    const exec: AsyncRemoteCallback = async (sql, params, method) => {
      const raw = conns[turn++ % conns.length]
      const stmt = raw.prepare(sql)
      if (method === 'run') {
        stmt.run(...params)
        return { rows: [] }
      }
      const rows = (stmt.all(...params) as Record<string, unknown>[]).map(r => Object.values(r))
      return { rows: method === 'get' ? (rows[0] ?? []) : rows }
    }
    try {
      const store = createStore(exec)
      await store.init(() => ({ groups: sampleGroups(), history: sampleHistory() }))
      await store.saveGroups([sampleGroups()[1]])
      expect(stripIds(await store.readGroups())).toEqual(stripIds([sampleGroups()[1]]))
      const res = await createStore(exec).init(() => { throw new Error('库非空') })
      expect(stripIds(res.groups)).toEqual(stripIds([sampleGroups()[1]]))
      expect(res.history).toEqual(sampleHistory())
    } finally {
      conns.forEach(c => c.close?.())
      fs.rmSync(path.dirname(file), { recursive: true, force: true })
    }
  })

  it.skipIf(!sqliteMod)('清空数据后重启不会重新调用 fallback 迁移旧数据', async () => {
    const { exec } = makeExec()
    const first = createStore(exec)
    await first.init(() => ({ groups: sampleGroups(), history: sampleHistory() }))
    await first.saveGroups([])
    await first.saveHistory([])
    let called = false
    const res = await createStore(exec).init(() => { called = true; return { groups: sampleGroups(), history: sampleHistory() } })
    expect(called).toBe(false)
    expect(res).toEqual({ groups: [], history: [] })
  })

  it.skipIf(!sqliteMod)('保存后重新读取，字段完整往返', async () => {
    const { exec } = makeExec()
    const store = createStore(exec)
    await store.init(() => ({ groups: [], history: [] }))
    await store.saveGroups(sampleGroups())
    await store.saveHistory(sampleHistory())
    const res = await createStore(exec).init(() => { throw new Error('库非空') })
    expect(stripIds(res.groups)).toEqual(stripIds(sampleGroups()))
    expect(res.history).toEqual(sampleHistory())
  })

  it.skipIf(!sqliteMod)('readGroups 读取已保存的分组与交易并分配唯一 id', async () => {
    const { exec } = makeExec()
    const store = createStore(exec)
    await store.init(() => ({ groups: [], history: [] }))
    await store.saveGroups(sampleGroups())
    const groups = await store.readGroups()
    expect(stripIds(groups)).toEqual(stripIds(sampleGroups()))
    const ids = groups.flatMap(g => [g.id, ...g.trades.map(t => t.id)])
    expect(new Set(ids).size).toBe(ids.length)
  })
})
