import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Frame } from '@smt/db'

export type OutboxRow = {
  id: number
  table_name: string
  row_json: string
  created_at: string
  sent_at: string | null
}

export type OutboxCount = { table_name: string; unsent: number; sent: number }

export type Logged = 'ticks' | 'cards' | 'call_ledger'

export type Store = {
  enqueue(table: string, row: object): void
  takeUnsent(limit: number): OutboxRow[]
  markSent(ids: number[]): void
  dropSent(before: string): number
  counts(): OutboxCount[]
  latest<T>(table: string): T | undefined
  addFrame(frame: Frame): void
  framesBetween(from: string, to: string): Frame[]
  frame(id: string): Frame | undefined
  logged<T extends { id: string }>(
    table: Logged,
    field: 'ts' | 'end_ts',
    from: string,
    to: string,
  ): T[]
  get(key: string): string | undefined
  set(key: string, value: string | null): void
  close(): void
}

const SCHEMA = `
create table if not exists outbox (
  id integer primary key autoincrement,
  table_name text not null,
  row_json text not null,
  created_at text not null,
  sent_at text
);
create index if not exists outbox_unsent on outbox (sent_at) where sent_at is null;
create table if not exists frames (
  id text primary key,
  tick_id text not null,
  ts text not null,
  monitor integer not null,
  focused integer not null,
  width integer not null,
  height integer not null,
  path text not null,
  sha1 text not null
);
create index if not exists frames_ts on frames (ts);
create table if not exists kv (key text primary key, value text not null);
`

type FrameRow = Omit<Frame, 'focused'> & { focused: number }

export function openStore(path: string, now: () => Date = () => new Date()): Store {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('pragma journal_mode = wal')
  db.exec('pragma synchronous = normal')
  db.exec(SCHEMA)
  return {
    enqueue(table, row) {
      db.prepare('insert into outbox (table_name, row_json, created_at) values (?, ?, ?)').run(
        table,
        JSON.stringify(row),
        now().toISOString(),
      )
    },
    takeUnsent(limit) {
      return db
        .prepare('select * from outbox where sent_at is null order by id limit ?')
        .all(limit) as OutboxRow[]
    },
    markSent(ids) {
      const mark = db.prepare('update outbox set sent_at = ? where id = ?')
      const at = now().toISOString()
      db.exec('begin')
      for (const id of ids) mark.run(at, id)
      db.exec('commit')
    },
    dropSent(before) {
      const res = db
        .prepare('delete from outbox where sent_at is not null and created_at < ?')
        .run(before)
      return Number(res.changes)
    },
    counts() {
      return db
        .prepare(
          `select table_name, count(*) filter (where sent_at is null) as unsent, count(*) filter (where sent_at is not null) as sent from outbox group by table_name order by table_name`,
        )
        .all() as OutboxCount[]
    },
    latest<T>(table: string) {
      const row = db
        .prepare('select row_json from outbox where table_name = ? order by id desc limit 1')
        .get(table) as { row_json: string } | undefined
      return row ? (JSON.parse(row.row_json) as T) : undefined
    },
    addFrame(f) {
      db.prepare('insert or replace into frames values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        f.id,
        f.tick_id,
        f.ts,
        f.monitor,
        f.focused ? 1 : 0,
        f.width,
        f.height,
        f.path,
        f.sha1,
      )
    },
    framesBetween(from, to) {
      const rows = db
        .prepare('select * from frames where ts >= ? and ts < ? order by ts, monitor')
        .all(from, to) as FrameRow[]
      return rows.map((r) => ({ ...r, focused: r.focused === 1 }))
    },
    frame(id) {
      const row = db.prepare('select * from frames where id = ?').get(id) as FrameRow | undefined
      return row ? { ...row, focused: row.focused === 1 } : undefined
    },
    logged<T extends { id: string }>(
      table: Logged,
      field: 'ts' | 'end_ts',
      from: string,
      to: string,
    ) {
      const rows = db
        .prepare(
          `select row_json from outbox where table_name = ? and json_extract(row_json, ?) >= ? and json_extract(row_json, ?) < ? order by id`,
        )
        .all(table, `$.${field}`, from, `$.${field}`, to) as { row_json: string }[]
      const byId = new Map<string, T>()
      for (const r of rows) {
        const row = JSON.parse(r.row_json) as T
        byId.set(row.id, row)
      }
      return [...byId.values()]
    },
    get(key) {
      const row = db.prepare('select value from kv where key = ?').get(key) as
        | { value: string }
        | undefined
      return row?.value
    },
    set(key, value) {
      if (value === null) db.prepare('delete from kv where key = ?').run(key)
      else db.prepare('insert or replace into kv values (?, ?)').run(key, value)
    },
    close: () => db.close(),
  }
}
