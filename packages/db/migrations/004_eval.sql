CREATE TABLE eval_questions (
  id text PRIMARY KEY,
  text text NOT NULL,
  type text NOT NULL CHECK (type IN (
    'last_time', 'duration', 'adjacency', 'order', 'count', 'tracking', 'abstain', 'content'
  )),
  asked_at timestamptz NOT NULL,
  gold jsonb NOT NULL,
  gold_kind text NOT NULL CHECK (gold_kind IN ('number', 'minutes', 'date', 'ids', 'text', 'abstain')),
  source text NOT NULL CHECK (source IN ('sql', 'owner', 'claude', 'logged')),
  status text NOT NULL CHECK (status IN ('draft', 'accepted', 'rejected')),
  created_at timestamptz NOT NULL
);
CREATE INDEX eval_questions_status_idx ON eval_questions (status);
CREATE INDEX eval_questions_asked_at_idx ON eval_questions (asked_at);

CREATE TABLE eval_runs (
  id text PRIMARY KEY,
  started_at timestamptz NOT NULL,
  variants text[] NOT NULL DEFAULT '{}',
  summary jsonb
);
CREATE INDEX eval_runs_started_at_idx ON eval_runs (started_at);

CREATE TABLE eval_results (
  id text PRIMARY KEY,
  run_id text NOT NULL,
  variant text NOT NULL CHECK (variant IN ('b0', 'full')),
  question_id text NOT NULL,
  answer_text text NOT NULL,
  cited_ids text[] NOT NULL DEFAULT '{}',
  dropped integer NOT NULL,
  input_tokens integer NOT NULL,
  output_tokens integer NOT NULL,
  turns integer NOT NULL,
  latency_ms integer NOT NULL,
  score double precision,
  correct boolean,
  grader text NOT NULL CHECK (grader IN ('code', 'owner', 'none')),
  created_at timestamptz NOT NULL
);
CREATE INDEX eval_results_run_id_idx ON eval_results (run_id);
CREATE INDEX eval_results_question_id_idx ON eval_results (question_id);
CREATE INDEX eval_results_created_at_idx ON eval_results (created_at);
