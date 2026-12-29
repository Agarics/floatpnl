import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const groups = sqliteTable('groups', {
  id: integer('id').primaryKey(),
  code: text('code').notNull(),
})

export const trades = sqliteTable('trades', {
  id: integer('id').primaryKey(),
  groupId: integer('group_id').notNull().references(() => groups.id),
  date: text('date').notNull(),
  baseSide: text('base_side').notNull(),
  basePrice: text('base_price').notNull(),
  qty: text('qty').notNull(),
  qtyMode: text('qty_mode').notNull(),
  time: text('time').notNull(),
  note: text('note').notNull(),
})

export const history = sqliteTable('history', {
  id: integer('id').primaryKey(),
  date: text('date').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  baseSide: text('base_side').notNull(),
  basePrice: text('base_price').notNull(),
  qty: text('qty').notNull(),
  qtyMode: text('qty_mode').notNull(),
  time: text('time').notNull(),
  note: text('note').notNull(),
  price: text('price').notNull(),
})

export const DDL: string[] = [
  'CREATE TABLE IF NOT EXISTS groups (id INTEGER PRIMARY KEY, code TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS trades (id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL REFERENCES groups(id), date TEXT NOT NULL, base_side TEXT NOT NULL, base_price TEXT NOT NULL, qty TEXT NOT NULL, qty_mode TEXT NOT NULL, time TEXT NOT NULL, note TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, date TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, base_side TEXT NOT NULL, base_price TEXT NOT NULL, qty TEXT NOT NULL, qty_mode TEXT NOT NULL, time TEXT NOT NULL, note TEXT NOT NULL, price TEXT NOT NULL)',
]
