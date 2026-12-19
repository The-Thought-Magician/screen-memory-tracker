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

type Provenance = {
  source_ids: string[]
  prompt_version: string
  model: string
  built_at: string
}

export type Episode = Provenance & {
  id: string
  start_ts: string
  end_ts: string
  active_min: number
  wall_min: number
  key: string
  kind: string
  capture_ids: string[]
  interruptions: number
  project_id: string | null
  title: string
  summary: string
  retrieval_text: string
}

export type Day = Provenance & {
  id: string
  metrics: Record<string, unknown>
  digest: string | null
  open_loops: string[]
}

export type Week = Provenance & {
  id: string
  start_day: string
  metrics: Record<string, unknown>
  deltas: Record<string, unknown>
  digest: string | null
}

export type Project = Provenance & {
  id: string
  name: string
  aliases: string[]
  repo_paths: string[]
  ticket_prefixes: string[]
  url_hosts: string[]
  summary: string | null
}

export type ProjectRule = {
  id: string
  project_id: string
  kind: 'repo' | 'ticket' | 'url_host' | 'app' | 'title'
  pattern: string
  created_at: string
}

export type EntityType = 'person' | 'document' | 'repo' | 'ticket' | 'url' | 'meeting'

export type Entity = Provenance & {
  id: string
  type: EntityType
  name: string
  first_seen: string
  last_seen: string
}

export type EntityAlias = {
  id: string
  entity_id: string
  alias: string
  source: 'code' | 'owner' | 'model'
  valid_from: string
}

export type Mention = Provenance & {
  id: string
  entity_id: string
  capture_id: string
  episode_id: string | null
  role: string
  ts: string
}

export type CommitmentStatus = 'open' | 'done' | 'superseded' | 'dropped' | 'snoozed'

export type Commitment = Provenance & {
  id: string
  text: string
  direction: 'i_owe' | 'owed_to_me'
  counterparty: string | null
  due_text: string | null
  due_ts: string | null
  quote: string
  capture_id: string
  status: CommitmentStatus
  created_ts: string
}

export type CommitmentEvent = {
  id: string
  commitment_id: string
  ts: string
  kind: 'opened' | 'done' | 'superseded' | 'dropped' | 'snoozed'
  evidence_capture_id: string | null
  by: 'rule' | 'model' | 'owner'
}

export type Fact = Provenance & {
  id: string
  kind: 'decision' | 'preference' | 'account' | 'deadline'
  text: string
  quote: string
  capture_id: string
  valid_from: string
  valid_to: string | null
}

export type Question = {
  id: string
  asked_at: string
  text: string
  as_of: string | null
}

export type Answer = {
  id: string
  question_id: string
  answered_at: string
  text: string
  plan: Record<string, unknown>
  tool_calls: Record<string, unknown>[]
  cited_ids: string[]
  input_tokens: number
  output_tokens: number
  latency_ms: number
  rating: number | null
  model: string
  prompt_version: string
}

export type EvalType =
  'last_time' | 'duration' | 'adjacency' | 'order' | 'count' | 'tracking' | 'abstain' | 'content'

export type EvalSource = 'sql' | 'owner' | 'claude' | 'logged'
export type EvalStatus = 'draft' | 'accepted' | 'rejected'

type EvalBase = {
  id: string
  text: string
  type: EvalType
  asked_at: string
  source: EvalSource
  status: EvalStatus
  created_at: string
}

export type EvalGold =
  | { gold_kind: 'number'; gold: { value: number } }
  | { gold_kind: 'minutes'; gold: { minutes: number } }
  | { gold_kind: 'date'; gold: { day: string } }
  | { gold_kind: 'ids'; gold: { ids: string[]; need: number; answer?: string } }
  | { gold_kind: 'text'; gold: { answer: string } }
  | { gold_kind: 'abstain'; gold: Record<string, never> }

export type EvalQuestion = EvalBase & EvalGold

export type EvalVariant = 'b0' | 'full'

export type EvalRun = {
  id: string
  started_at: string
  variants: EvalVariant[]
  summary: Record<string, unknown> | null
}

export type EvalResult = {
  id: string
  run_id: string
  variant: EvalVariant
  question_id: string
  answer_text: string
  cited_ids: string[]
  dropped: number
  input_tokens: number
  output_tokens: number
  turns: number
  latency_ms: number
  score: number | null
  correct: boolean | null
  grader: 'code' | 'owner' | 'none'
  created_at: string
}
