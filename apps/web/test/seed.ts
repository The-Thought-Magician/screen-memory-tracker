import type { Query } from '@smt/db'

export async function addTick(
  q: Query,
  id: string,
  ts: string,
  state = 'active',
  app: string | null = 'Code.exe',
  offset = 330,
): Promise<void> {
  await q(
    `INSERT INTO ticks (id, ts, tz_offset_min, state, idle_sec, fg_app, changed)
     VALUES ($1, $2, $3, $4, 0, $5, true)`,
    [id, ts, offset, state, app],
  )
}

export async function addTicksEvery2Min(
  q: Query,
  prefix: string,
  from: string,
  to: string,
  app: string,
): Promise<void> {
  await q(
    `INSERT INTO ticks (id, ts, tz_offset_min, state, idle_sec, fg_app, changed)
     SELECT $1 || to_char(g, 'YYYYMMDDHH24MI'), g, 330, 'active', 0, $4, true
     FROM generate_series($2::timestamptz, $3::timestamptz, interval '2 minutes') AS g`,
    [prefix, from, to, app],
  )
}

export async function addCard(
  q: Query,
  id: string,
  start: string,
  end: string,
  category: string,
  title: string,
  frames: string[] = [],
): Promise<void> {
  await q(
    `INSERT INTO cards (id, batch_id, start_ts, end_ts, category, title, summary, detail,
       frame_ids, prompt_version, model, built_at)
     VALUES ($1, 'b1', $2, $3, $4, $5, 'sum ' || $5, 'detail', $6, 'v1', 'm', now())`,
    [id, start, end, category, title, frames],
  )
}

export async function addEpisode(
  q: Query,
  id: string,
  start: string,
  end: string,
  title: string,
  captures: string[] = [],
): Promise<void> {
  await q(
    `INSERT INTO episodes (id, start_ts, end_ts, active_min, wall_min, key, kind, capture_ids,
       title, summary, retrieval_text, prompt_version, model, built_at)
     VALUES ($1, $2, $3, 10, 10, 'k', 'coding', $4, $5, 'episode summary', 'r', 'v1', 'm', now())`,
    [id, start, end, captures, title],
  )
}
