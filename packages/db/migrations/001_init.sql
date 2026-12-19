CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE FUNCTION smt_join(text[]) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT array_to_string($1, ' ') $$;

CREATE TABLE ticks (
  id text PRIMARY KEY,
  ts timestamptz NOT NULL,
  tz_offset_min integer NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'idle', 'locked', 'paused')),
  idle_sec integer NOT NULL,
  fg_monitor integer,
  fg_app text,
  fg_title text,
  fg_url text,
  changed boolean NOT NULL,
  frame_ids text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX ticks_ts_idx ON ticks (ts);
CREATE INDEX ticks_fg_title_trgm ON ticks USING gin (fg_title gin_trgm_ops);

CREATE TABLE coverage (
  id text PRIMARY KEY,
  from_ts timestamptz NOT NULL,
  to_ts timestamptz,
  kind text NOT NULL CHECK (kind IN ('agent_up', 'agent_down', 'asleep', 'paused', 'quota_paused'))
);
CREATE INDEX coverage_from_ts_idx ON coverage (from_ts);
CREATE INDEX coverage_to_ts_idx ON coverage (to_ts);

CREATE TABLE frames (
  id text PRIMARY KEY,
  tick_id text NOT NULL,
  ts timestamptz NOT NULL,
  monitor integer NOT NULL,
  focused boolean NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  path text NOT NULL,
  sha1 text NOT NULL
);
CREATE INDEX frames_ts_idx ON frames (ts);
CREATE INDEX frames_tick_id_idx ON frames (tick_id);

CREATE TABLE batches (
  id text PRIMARY KEY,
  from_ts timestamptz NOT NULL,
  to_ts timestamptz NOT NULL,
  frame_ids text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  attempts integer NOT NULL,
  error text,
  prompt_version text NOT NULL,
  model text NOT NULL
);
CREATE INDEX batches_from_ts_idx ON batches (from_ts);
CREATE INDEX batches_to_ts_idx ON batches (to_ts);

CREATE TABLE cards (
  id text PRIMARY KEY,
  batch_id text NOT NULL,
  start_ts timestamptz NOT NULL,
  end_ts timestamptz NOT NULL,
  category text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  detail text NOT NULL,
  apps text[] NOT NULL DEFAULT '{}',
  project_guess text,
  frame_ids text[] NOT NULL DEFAULT '{}',
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english'::regconfig, title), 'A')
    || setweight(to_tsvector('english'::regconfig, summary), 'B')
    || setweight(to_tsvector('english'::regconfig, detail), 'C')
  ) STORED
);
CREATE INDEX cards_start_ts_idx ON cards (start_ts);
CREATE INDEX cards_end_ts_idx ON cards (end_ts);
CREATE INDEX cards_batch_id_idx ON cards (batch_id);
CREATE INDEX cards_tsv_idx ON cards USING gin (tsv);

CREATE TABLE captures (
  frame_id text PRIMARY KEY,
  batch_id text NOT NULL,
  ts timestamptz NOT NULL,
  activity text NOT NULL,
  apps text[] NOT NULL DEFAULT '{}',
  documents text[] NOT NULL DEFAULT '{}',
  urls text[] NOT NULL DEFAULT '{}',
  people text[] NOT NULL DEFAULT '{}',
  queries text[] NOT NULL DEFAULT '{}',
  action_items text[] NOT NULL DEFAULT '{}',
  promises jsonb NOT NULL DEFAULT '[]',
  visible_text text NOT NULL,
  retrieval_text text NOT NULL,
  keywords text[] NOT NULL DEFAULT '{}',
  capture_quality text NOT NULL CHECK (capture_quality IN ('good', 'partial', 'junk')),
  confidence double precision NOT NULL,
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text,
  model text,
  built_at timestamptz NOT NULL DEFAULT now(),
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english'::regconfig, retrieval_text), 'A')
    || setweight(to_tsvector('english'::regconfig, smt_join(keywords)), 'A')
    || setweight(to_tsvector('english'::regconfig, activity), 'B')
    || setweight(to_tsvector('english'::regconfig, visible_text), 'C')
  ) STORED,
  tsv_simple tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, visible_text)) STORED
);
CREATE INDEX captures_ts_idx ON captures (ts);
CREATE INDEX captures_batch_id_idx ON captures (batch_id);
CREATE INDEX captures_tsv_idx ON captures USING gin (tsv);
CREATE INDEX captures_tsv_simple_idx ON captures USING gin (tsv_simple);

CREATE TABLE episodes (
  id text PRIMARY KEY,
  start_ts timestamptz NOT NULL,
  end_ts timestamptz NOT NULL,
  active_min double precision NOT NULL,
  wall_min double precision NOT NULL,
  key text NOT NULL,
  kind text NOT NULL,
  capture_ids text[] NOT NULL DEFAULT '{}',
  interruptions integer NOT NULL DEFAULT 0,
  project_id text,
  title text NOT NULL,
  summary text NOT NULL,
  retrieval_text text NOT NULL,
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english'::regconfig, title), 'A')
    || setweight(to_tsvector('english'::regconfig, summary), 'B')
    || setweight(to_tsvector('english'::regconfig, retrieval_text), 'B')
  ) STORED
);
CREATE INDEX episodes_start_ts_idx ON episodes (start_ts);
CREATE INDEX episodes_end_ts_idx ON episodes (end_ts);
CREATE INDEX episodes_project_id_idx ON episodes (project_id);
CREATE INDEX episodes_tsv_idx ON episodes USING gin (tsv);

CREATE TABLE days (
  id text PRIMARY KEY CHECK (id ~ '^\d{4}-\d{2}-\d{2}$'),
  metrics jsonb NOT NULL DEFAULT '{}',
  digest text,
  open_loops text[] NOT NULL DEFAULT '{}',
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL
);

CREATE TABLE weeks (
  id text PRIMARY KEY,
  start_day text NOT NULL CHECK (start_day ~ '^\d{4}-\d{2}-\d{2}$'),
  metrics jsonb NOT NULL DEFAULT '{}',
  deltas jsonb NOT NULL DEFAULT '{}',
  digest text,
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL
);
CREATE INDEX weeks_start_day_idx ON weeks (start_day);

CREATE TABLE projects (
  id text PRIMARY KEY,
  name text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  repo_paths text[] NOT NULL DEFAULT '{}',
  ticket_prefixes text[] NOT NULL DEFAULT '{}',
  url_hosts text[] NOT NULL DEFAULT '{}',
  summary text,
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL
);

CREATE TABLE project_rules (
  id text PRIMARY KEY,
  project_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('repo', 'ticket', 'url_host', 'app', 'title')),
  pattern text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX project_rules_project_id_idx ON project_rules (project_id);
CREATE INDEX project_rules_created_at_idx ON project_rules (created_at);

CREATE TABLE entities (
  id text PRIMARY KEY,
  type text NOT NULL CHECK (type IN ('person', 'document', 'repo', 'ticket', 'url', 'meeting')),
  name text NOT NULL,
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL,
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL
);
CREATE INDEX entities_first_seen_idx ON entities (first_seen);
CREATE INDEX entities_last_seen_idx ON entities (last_seen);
CREATE INDEX entities_name_trgm ON entities USING gin (name gin_trgm_ops);

CREATE TABLE entity_aliases (
  id text PRIMARY KEY,
  entity_id text NOT NULL,
  alias text NOT NULL,
  source text NOT NULL CHECK (source IN ('code', 'owner', 'model')),
  valid_from timestamptz NOT NULL
);
CREATE INDEX entity_aliases_entity_id_idx ON entity_aliases (entity_id);
CREATE INDEX entity_aliases_valid_from_idx ON entity_aliases (valid_from);
CREATE INDEX entity_aliases_alias_trgm ON entity_aliases USING gin (alias gin_trgm_ops);

CREATE TABLE mentions (
  id text PRIMARY KEY,
  entity_id text NOT NULL,
  capture_id text NOT NULL,
  episode_id text,
  role text NOT NULL,
  ts timestamptz NOT NULL,
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL
);
CREATE INDEX mentions_ts_idx ON mentions (ts);
CREATE INDEX mentions_entity_id_idx ON mentions (entity_id);
CREATE INDEX mentions_capture_id_idx ON mentions (capture_id);
CREATE INDEX mentions_episode_id_idx ON mentions (episode_id);

CREATE TABLE commitments (
  id text PRIMARY KEY,
  text text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('i_owe', 'owed_to_me')),
  counterparty text,
  due_text text,
  due_ts timestamptz,
  quote text NOT NULL,
  capture_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('open', 'done', 'superseded', 'dropped', 'snoozed')),
  created_ts timestamptz NOT NULL,
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL
);
CREATE INDEX commitments_created_ts_idx ON commitments (created_ts);
CREATE INDEX commitments_due_ts_idx ON commitments (due_ts);
CREATE INDEX commitments_status_idx ON commitments (status);

CREATE TABLE commitment_events (
  id text PRIMARY KEY,
  commitment_id text NOT NULL,
  ts timestamptz NOT NULL,
  kind text NOT NULL CHECK (kind IN ('opened', 'done', 'superseded', 'dropped', 'snoozed')),
  evidence_capture_id text,
  by text NOT NULL CHECK (by IN ('rule', 'model', 'owner'))
);
CREATE INDEX commitment_events_ts_idx ON commitment_events (ts);
CREATE INDEX commitment_events_commitment_id_idx ON commitment_events (commitment_id);

CREATE TABLE facts (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('decision', 'preference', 'account', 'deadline')),
  text text NOT NULL,
  quote text NOT NULL,
  capture_id text NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_to timestamptz,
  source_ids text[] NOT NULL DEFAULT '{}',
  prompt_version text NOT NULL,
  model text NOT NULL,
  built_at timestamptz NOT NULL
);
CREATE INDEX facts_valid_from_idx ON facts (valid_from);
CREATE INDEX facts_valid_to_idx ON facts (valid_to);

CREATE TABLE questions (
  id text PRIMARY KEY,
  asked_at timestamptz NOT NULL,
  text text NOT NULL,
  as_of timestamptz
);
CREATE INDEX questions_asked_at_idx ON questions (asked_at);

CREATE TABLE answers (
  id text PRIMARY KEY,
  question_id text NOT NULL,
  answered_at timestamptz NOT NULL,
  text text NOT NULL,
  plan jsonb NOT NULL DEFAULT '{}',
  tool_calls jsonb NOT NULL DEFAULT '[]',
  cited_ids text[] NOT NULL DEFAULT '{}',
  input_tokens integer NOT NULL,
  output_tokens integer NOT NULL,
  latency_ms integer NOT NULL,
  rating integer,
  model text NOT NULL,
  prompt_version text NOT NULL
);
CREATE INDEX answers_answered_at_idx ON answers (answered_at);
CREATE INDEX answers_question_id_idx ON answers (question_id);

CREATE TABLE call_ledger (
  id text PRIMARY KEY,
  ts timestamptz NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('batch', 'nightly', 'weekly', 'question', 'eval', 'backfill')),
  ref_id text,
  model text NOT NULL,
  ok boolean NOT NULL,
  input_tokens integer NOT NULL,
  output_tokens integer NOT NULL,
  duration_ms integer NOT NULL,
  error text
);
CREATE INDEX call_ledger_ts_idx ON call_ledger (ts);

CREATE TABLE owner_credentials (
  id text PRIMARY KEY,
  public_key text NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX owner_credentials_created_at_idx ON owner_credentials (created_at);

CREATE TABLE setup_codes (
  hash text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX setup_codes_expires_at_idx ON setup_codes (expires_at);
