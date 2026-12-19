CREATE FUNCTION smt_make_reader(pw text) RETURNS void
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
    facts, questions, answers, call_ledger
  TO smt_reader;
END
$$;
