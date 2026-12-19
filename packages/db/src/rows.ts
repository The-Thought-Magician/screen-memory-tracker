// Row shapes shared by the agent's local queue and Neon. Times are UTC ISO strings.

export type TickState = 'active' | 'idle' | 'locked' | 'paused'

export type Tick = {
  id: string
  ts: string
  tz_offset_min: number
  state: TickState
  idle_sec: number
  fg_monitor: number | null
  fg_app: string | null
  fg_title: string | null
  fg_url: string | null
  changed: boolean
  frame_ids: string[]
}

export type CoverageKind = 'agent_up' | 'agent_down' | 'asleep' | 'paused' | 'quota_paused'

export type Coverage = {
  id: string
  from_ts: string
  to_ts: string | null
  kind: CoverageKind
}

export type Frame = {
  id: string
  tick_id: string
  ts: string
  monitor: number
  focused: boolean
  width: number
  height: number
  path: string
  sha1: string
}

export type BatchStatus = 'pending' | 'done' | 'failed'

export type Batch = {
  id: string
  from_ts: string
  to_ts: string
  frame_ids: string[]
  status: BatchStatus
  attempts: number
  error: string | null
  prompt_version: string
  model: string
}

export type Card = {
  id: string
  batch_id: string
  start_ts: string
  end_ts: string
  category: string
  title: string
  summary: string
  detail: string
  apps: string[]
  project_guess: string | null
  frame_ids: string[]
  prompt_version: string
  model: string
  built_at: string
}

export type CommitmentCandidate = {
  text: string
  direction: 'i_owe' | 'owed_to_me'
  counterparty: string | null
  due_text: string | null
  quote: string
}

export type Capture = {
  frame_id: string
  batch_id: string
  ts: string
  activity: string
  apps: string[]
  documents: string[]
  urls: string[]
  people: string[]
  queries: string[]
  action_items: string[]
  promises: CommitmentCandidate[]
  visible_text: string
  retrieval_text: string
  keywords: string[]
  capture_quality: 'good' | 'partial' | 'junk'
  confidence: number
}

export type CallPurpose = 'batch' | 'nightly' | 'weekly' | 'question' | 'eval' | 'backfill'

export type CallLedger = {
  id: string
  ts: string
  purpose: CallPurpose
  ref_id: string | null
  model: string
  ok: boolean
  input_tokens: number
  output_tokens: number
  duration_ms: number
  error: string | null
}
