// groups / trades / history 为旧版表结构，仅用于首次迁移；数据现存于 state 表（键值 JSON）
export const DDL: string[] = [
  'CREATE TABLE IF NOT EXISTS groups (id INTEGER PRIMARY KEY, code TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS trades (id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL REFERENCES groups(id), date TEXT NOT NULL, base_side TEXT NOT NULL, base_price TEXT NOT NULL, qty TEXT NOT NULL, qty_mode TEXT NOT NULL, time TEXT NOT NULL, note TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, date TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, base_side TEXT NOT NULL, base_price TEXT NOT NULL, qty TEXT NOT NULL, qty_mode TEXT NOT NULL, time TEXT NOT NULL, note TEXT NOT NULL, price TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
]
