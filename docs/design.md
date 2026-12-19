# Design

Screen Memory Tracker records what happens on a Windows laptop's two monitors and turns it into a searchable memory.
The research behind each choice is in `docs/research/` (01 to 07); `07-unified-design.md` is the merged design this file follows, with the changes listed at the end.

## Parts

| Part | Runs on | Job |
|---|---|---|
| `apps/agent` | laptop, in WSL, as a systemd user service | ticks, screenshots, `claude -p` analysis, local queue, flush to Neon, nightly jobs, answers questions |
| `apps/agent/worker` | Windows, started by the agent | C# GDI capture worker (from copy-pasta), foreground window, idle time, lock state |
| `apps/web` | Vercel, `memory.chiranjeet.site` | passkey login, timeline, metrics, digests, promises, ask box |
| `packages/db` | both | schema migrations, typed queries, logical-day and time maths |
| Neon Postgres | cloud | every row except screenshots |
| Upstash Redis | cloud | relay between the page and the laptop: questions, answers, thumbnails, laptop heartbeat |

## Capture

Every 2 minutes the agent writes a tick: UTC time, Windows offset, state (active, idle, locked, paused), focused monitor, foreground app, window title and URL when readable.
Idle means no input for 5 minutes (`GetLastInputInfo`).
When active and not locked, the worker captures both monitors; a frame whose downscaled thumbnail differs from the previous one by under 5% is marked unchanged and not stored.
Changed frames are saved as WebP on the laptop under `data/shots/YYYY/MM/DD/` and deleted after 30 days.
Locked and UAC desktops are detected with `OpenInputDesktop` and never produce a frame.

## Analysis

Every 15 active minutes the agent sends that window's changed frames (up to 8, each downscaled to 1456 px wide, labelled with IST time and focused monitor) plus the tick list to one `claude -p` call.
The call returns activity cards (10 to 60 minutes) and per-frame details: apps, documents, URLs, people, search queries, action items, promises, visible text, a dated `retrieval_text` and search keywords.
Card prompts adapt Dayflow's (MIT, notice in `THIRD_PARTY.md`).
Flags: `-p --safe-mode --strict-mcp-config --no-session-persistence --tools "" --model claude-sonnet-5-5 --input-format stream-json --output-format json --json-schema <schema>`.
The child process runs with `ANTHROPIC_API_KEY` removed, so calls use the subscription login, in an empty working directory.
Each batch has an idempotency key; a failed batch is retried at most 3 times, then stored as `analysed=false` with its ticks intact.
Rate-limit errors pause analysis and backfill later, capped per night.
Every call is written to `call_ledger` with purpose and tokens, and each purpose has a daily cap.

## Memory

Rows are written to a local SQLite queue and flushed to Neon every 20 minutes, so Neon's free compute stays under its cap.

| Level | Table | Written by |
|---|---|---|
| ticks, coverage | `ticks`, `coverage` | agent, no model |
| frames and cards | `captures`, `cards` | batch call, then a code validator |
| episodes | `episodes` | code segmenter over ticks and cards; titles nightly |
| days, weeks | `days`, `weeks` | SQL metrics, then one nightly or Sunday call for the digest |
| projects | `projects`, `project_rules` | owner rules, nightly model for unassigned episodes |
| entities | `entities`, `entity_aliases`, `mentions` | code normaliser over card JSON |
| promises, facts | `commitments`, `commitment_events`, `facts` | candidates from cards; nightly call proposes `done` with evidence; owner confirms |
| questions | `questions`, `answers`, `call_ledger` | agent and web |

Every derived row stores `source_ids`, `prompt_version`, `model` and `built_at` and can be rebuilt.
Time is stored in UTC; the logical day runs 04:00 to 04:00 IST.
Focus metrics count the focused monitor only; meeting time counts from either monitor as `meeting_min`.
Durations, counts and dates are SQL; the model never does arithmetic.

## Search and answers

Search is Postgres full text over `retrieval_text`, keywords, visible text and titles, plus `pg_trgm` on names, titles and URLs, fused with reciprocal rank fusion (k = 60).
It searches episodes first, then captures inside the top episodes.
No embeddings in v1; Voyage is added only if the evaluation shows wording misses.

A question typed on the page goes into a Redis list; the laptop takes it with a blocking pop.
The laptop runs `claude -p` with only the memory MCP tools allowed (`search`, `timeline`, `neighbors`, `entity`, `facts`, `metrics`, `coverage`, `get`, `sql`), at most 6 turns, over a SELECT-only Postgres role.
Code checks every cited ID and number before the answer is stored in Neon and shown as plain text.
When the laptop heartbeat key is missing, the page says the laptop is offline; timeline, metrics and digests still load from Neon.
Thumbnails are fetched from the laptop through the same relay on request and are never stored off the laptop.

## Dashboard

Owner-only passkey (WebAuthn).
The first passkey is registered with a one-time code printed by `smt setup-code` on the laptop; registration closes after that.
Pages: day timeline with episodes and thumbnails, focus metrics, daily and weekly digests, open promises, ask box with cited answers.
Strict Content-Security-Policy; answers render as text, never as HTML or Markdown images.

## Evaluation

The rejected baseline (full text plus filters, top 20 rows, one call) is built first as a control.
About 150 questions (60% generated from SQL with exact answers, 30% drafted by Claude and checked by the owner, 10% abstention probes) run as of each question's date at 3 and at 9+ weeks.
The design must beat the baseline by 10 points overall, lose no more than 5 points on any question type, and cite valid rows 95% of the time.

## Changes from 07

- Analysis is one call per 15 active minutes, not one per capture.
- No privacy guard: no app denylist, no redaction pass (owner decision); secrets on screen will be stored.
- Answers run only on the laptop; there is no API fallback from Vercel.
- Embeddings are out of v1.
