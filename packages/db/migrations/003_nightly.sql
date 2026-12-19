CREATE TABLE project_proposals (
  id text PRIMARY KEY,
  episode_id text NOT NULL,
  name_key text NOT NULL,
  name text NOT NULL,
  proposed_at timestamptz NOT NULL
);
CREATE INDEX project_proposals_name_key_idx ON project_proposals (name_key);
CREATE INDEX project_proposals_proposed_at_idx ON project_proposals (proposed_at);

CREATE VIEW commitments_view AS
SELECT c.*,
  CASE
    WHEN c.status <> 'open' THEN c.status
    WHEN EXISTS (
      SELECT 1 FROM commitment_events e
      WHERE e.commitment_id = c.id AND e.by = 'owner' AND e.kind = 'done'
    ) THEN 'done'
    WHEN EXISTS (
      SELECT 1 FROM commitment_events e
      WHERE e.commitment_id = c.id AND e.by = 'owner' AND e.kind = 'dropped'
    ) THEN 'dropped'
    WHEN COALESCE(
      (SELECT max(e.ts) FROM commitment_events e WHERE e.commitment_id = c.id),
      c.created_ts
    ) < now() - interval '14 days' THEN 'unconfirmed'
    ELSE 'open'
  END AS shown_status
FROM commitments c;

CREATE OR REPLACE FUNCTION smt_make_reader(pw text) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smt_reader') THEN
    EXECUTE format('ALTER ROLE smt_reader LOGIN PASSWORD %L', pw);
  ELSE
    EXECUTE format('CREATE ROLE smt_reader LOGIN PASSWORD %L', pw);
  END IF;
  ALTER ROLE smt_reader SET statement_timeout = '10s';
  ALTER ROLE smt_reader SET default_transaction_read_only = on;
  GRANT USAGE ON SCHEMA public TO smt_reader;
  GRANT SELECT ON
    ticks, coverage, frames, batches, cards, captures, episodes, days, weeks, projects,
    project_rules, entities, entity_aliases, mentions, commitments, commitment_events,
    facts, questions, answers, call_ledger, project_proposals, commitments_view
  TO smt_reader;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smt_reader') THEN
    GRANT SELECT ON project_proposals, commitments_view TO smt_reader;
  END IF;
END
$$;
