# 07: Unified memory design, red team and build plan

Written 2026-12-19 (UTC) as the second-wave synthesis of reports 01-04 and the earlier study `workelate/docs/research/agent-memory.md`.
Times in data are UTC; times shown to the owner are IST.
Evidence labels follow the first-wave reports: **[F]** body read, **[A]** abstract only, **[S]** secondary or search snippet, **[V]** vendor or author reporting on their own system, **[I]** my inference.
New sources read in this wave are listed at the end.

## 1. Answer first

The rejected baseline ("Postgres full-text plus filters, then Claude reads about 20 dated rows") is a single retrieval shot over flat rows.
The best-evidenced design keeps that search as one tool and changes five things around it:

1. **Memory has levels.** Heartbeat ticks and model-read captures are the leaves; code cuts them into episodes; days, weeks, projects, entities and commitments hang off the episodes.
   Rollups route the search and the leaves answer (TiMem, Activity Frames, LongMemEval).
2. **Code does all arithmetic.** Durations, counts, "last time", ordering and date ranges come from SQL, never from the model (Activity Frames 98.4% vs 66.1% for a Sonnet-written summary; TimelineQA's collapse as evidence rows grow).
3. **Promises and people are rows, not similarity guesses.** Commitments are an append-only event table, and "current status" is a query.
4. **The answer step is an agent loop over typed, read-only tools** (search, timeline, neighbors, entity, commitments, metrics, get, plus a guarded read-only SQL escape hatch), with a sufficiency check before answering.
   EviMem's loop lifted temporal accuracy from 58.8% to 81.6% on LoCoMo over single-pass retrieval [F]; LifeIR's multi-round event expansion lifted MAP from 0.191 to 0.265 [F, via 01].
5. **Every derived row cites its sources**, every answer cites row IDs that code checks, and the eval set proves the design beats the baseline per question type before anything is kept.

Vectors are optional and are an owner decision (D2), because the gain comes mostly from points 1-4, and the query must be embedded on Vercel when the laptop is off.
Write-side cost is 0 extra calls per capture plus about 4-5 nightly `claude -p` calls; read-side cost is one `claude -p` session per question with 2-6 model turns.

## 2. Where the reports disagree, and how this design resolves it

| Topic | Positions | Resolution | Why |
|---|---|---|---|
| Who cuts episodes | 01: the model decides "continue or new" inline, like Dayflow. 02, 04: deterministic code rules, like Activity Frames. | Code cuts episodes; the capture call adds a free `same_activity_as_previous` flag and `project_guess`; a nightly model pass may only propose merges or splits, which code applies. | Activity Frames shows code-built episodes beat model summaries on time questions [F]; Shen, Li and Dietterich found per-window predictions give far too many false switches and smoothing fixes it [S]; the flag carries Dayflow's "split on goal change, not tool change" signal at zero calls. |
| Who resolves "last Tuesday" | 03: the model writes UTC bounds. 01, 04, prior study: the model never does date arithmetic. | The model emits a relative time spec (`{"rel":"last_week"}`, `{"day":"2026-12-15"}`, `{"weekday":"tue","which":"last"}`); code turns it into UTC bounds using the same 04:00 IST logical-day boundary as the `days` table; the prompt carries a 21-row calendar (date, weekday, logical-day ID) so the model only picks rows. | LongMemEval says time-range extraction helps only with a strong extractor [F], so the model does the language; GeoTemp and StaleBench say models fail at the arithmetic [P], so code does the math; one boundary rule stops "yesterday" meaning midnight-to-midnight in one place and 04:00-to-04:00 in another. |
| Fixed tools or raw SQL | 01: maybe raw read-only SQL, like Dayflow. 03: fixed tools. 02: SQL loop only as "dig deeper". | Fixed typed tools are the default; a `sql` tool over read-only views, with a statement timeout and row cap, is the escape hatch for questions the tools cannot express. | MOSS uses exactly this split (profiler-generated SQL, agent writes SQL only beyond the profiler) but has no benchmark yet [F, author report]; dbt's benchmark has Claude Sonnet 4.6 at 98.2% via a modelled layer vs 90.0% free text-to-SQL [S][V, vendor sells the layer]. |
| One shot or a loop | 02: 2 calls per question, loop only on demand. 03: tool loop by default. | One `claude -p` session per question with a tool loop capped at 6 turns and a per-question token cap; the prompt asks for an explicit "is the evidence sufficient, what is missing" note before each extra search. | EviMem's sufficiency-driven loop is the main thing the baseline lacks (temporal 58.8% → 81.6%, 2-6 calls) [F]; inside one `claude -p` session the extra turns cost tokens, not extra process starts. |
| Embeddings | 01, 02, 04: open. 03: Voyage `voyage-4` from day one. | Owner decision D2; recommendation is to ship phase 1 without vectors, measure, and add Voyage at episode level only if paraphrase questions miss. | Keyword search inside an agent loop reached over 90% of vector RAG [A]; LSC found embedding gains saturated after 2022 [F, via 01]; OpenLifelogQA dense beat BM25 at Recall@1 (37.65% vs 22.99%), partly from date-format mismatch our dated `retrieval_text` removes [F, via 01]. |
| Reranker | 03: Voyage `rerank-3-lite` on top 50. Others: none. | Deferred until vectors exist and eval shows ranking (not recall) failures. | At about 10k episodes a year, a time filter plus RRF leaves tens of candidates, which the model reads directly. |
| Rollup levels | 01: hour + day. 02: day, week, month. 04: day, week, projects. | Day and week digests, project summaries weekly; month is SQL metrics only with an optional digest; no hour level. | TiMem's upper levels alone score 57.08 vs 75.30 with leaves [F], so levels are routing aids; trends are SQL over `episodes.active_min`; an hour is 1-3 episodes, which the timeline already shows. |
| How much screen text to keep | 03: cap OCR at 2 KB, maybe drop after 90 days. 02, 04: the capture JSON is the only lasting record, keep it whole. | Keep a model-written `visible_text` field (key verbatim strings: headings, error messages, commands, URLs, names) capped at 1.5 KB, forever, after redaction. | Screenshots die at 30 days and captions already trail pixels by about 20 points on dense screens [A, 2612.16433]; exact-string questions ("what was that error") need verbatim text, not a summary. |
| Where answers run | 01, 02, 04: open. 03: laptop relay with metered Haiku fallback. | Owner decision D1; retrieval tools always run on Vercel; the written answer runs on the laptop's `claude -p` through a relay. | Keeps "Claude only via `claude -p`" intact; search results still work when the laptop is off. |

## 3. The design

### 3.1 Tables and levels

All tables live in one Neon Postgres database.
Every derived row carries `source_ids`, `prompt_version`, `model` and `built_at` so it can be audited and rebuilt.

| Level | Table | Key fields | Written by | When |
|---|---|---|---|---|
| 0a | `ticks` | `ts`, `tz_offset_min`, `state` (active, idle, locked, agent_paused, skipped_private), `fg_monitor`, `fg_app`, `fg_title`, `fg_url` if readable, `changed`, `capture_id` | WSL agent, no model; foreground window read through `powershell.exe` | every 2 min while the agent runs |
| 0b | `coverage` | `from`, `to`, `kind` (agent_up, agent_down, quota_paused, laptop_asleep) | agent, from tick gaps and its own lifecycle | on start, stop, wake and pause |
| 0c | `captures` | `id`, `ts`, `monitors` (focus and other), `json` (activity, apps, documents, URLs, people, action items, `visible_text`, `retrieval_text`, `keywords`, `same_activity_as_previous`, `project_guess`, `capture_quality`, `confidence`), `tsv` | the existing per-capture `claude -p` call, then a code validator and redactor | on each changed, non-idle tick (100-200 a day) |
| 1 | `episodes` | `start`, `end`, `active_min` (from ticks), `wall_min`, `key`, `kind`, `capture_ids`, `interruptions`, `project_id`, `title`, `summary`, `retrieval_text`, `tsv`, optional `emb` | code segmenter; titles and summaries by the nightly call | segmenter at each flush; titles nightly |
| 2 | `days` | logical-day ID (04:00-04:00 local), code metrics, `digest`, `open_loops` | SQL at day close, then one nightly call | nightly |
| 3 | `weeks` | metrics, week-over-week deltas, `digest` | SQL, then one Sunday-night call | weekly |
| 3m | `months` | metrics only; optional digest from week digests plus metrics | SQL; optional call | monthly |
| P | `projects`, `project_rules` | name, aliases, repo paths, ticket prefixes, URL hosts, weekly `summary` | owner and rules first, nightly model for unassigned episodes | rules at segmentation; summary weekly |
| E | `entities`, `entity_aliases`, `mentions` | type (person, document, repo, ticket, url, meeting), canonical name, first and last seen; alias rows with `source` and `valid_from`; mention rows linking capture, episode, entity and role | code normaliser (canonical URLs, repo roots, ticket regex, file paths) from the capture JSON; owner adds aliases | at each flush; model-proposed merges deferred (section 6) |
| C | `commitments`, `commitment_events` | text, direction (I owe / owed to me), counterparty, `due` parsed in code, `quote`, source capture; events opened, done, superseded, dropped, snoozed, with evidence capture and `by` (rule, model, owner) | candidates from the capture JSON; nightly call dedupes and proposes `done` with evidence; owner confirms in the dashboard | flush and nightly |
| F | `facts` | durable statements (decision, preference, account, deadline) with source capture and `valid_from`, `valid_to` | nightly call, only with a quote and a source ID | nightly |
| Q | `questions`, `answers`, `call_ledger` | question, asked_at, plan, tool calls, cited IDs, tokens, latency, owner rating; every `claude -p` call with purpose and tokens | Vercel and the agent | every question and call |

`facts` is the thinnest table on purpose.
LongMemEval found that facts help as extra index keys on raw values but hurt as replacements [F], and 2604.01707 found raw text plus facts beats triples alone [F, via 02].
So the same extracted facts are also appended to the `retrieval_text` of their episode.

### 3.2 What the capture call returns (zero extra calls)

The existing call gets the previous capture's title and the open episode's title, the list of known projects and the 30 most-seen people, and which monitor has focus.
It returns the fields in table 0c.
`retrieval_text` is two or three self-contained sentences that start with the logical date, weekday and IST time ("Wed 2026-12-16, 14:05 IST, VS Code on repo X, ..."), which is Anthropic's contextual retrieval done for free [F, via 03] and removes OpenLifelogQA's date-format failure.
`keywords` holds 5-10 synonyms and likely search words, which is document expansion (Doc2Query family) and the cheap substitute for vectors; Doc2Query++ warns that naive expansion can hurt dense retrieval [A], so keywords go into `tsv` only, never into embeddings.

### 3.3 Retrieval stack

1. **Lexical:** `tsvector` over `retrieval_text`, `keywords`, `visible_text` and titles, with GIN and `ts_rank_cd`; a second `simple`-config `tsv` for non-English or mixed-language text; `pg_trgm` on people names, window titles and URLs for typos and exact strings.
   Try Lakebase BM25 only if a one-minute `CREATE EXTENSION lakebase_text` test passes on the Free plan (open in 03).
2. **Vectors (only if D2 says yes):** Voyage `voyage-4` (or `-lite`), `halfvec(1024)`, on episodes, commitments and facts, not on captures; exact scan inside the time filter, no HNSW below about 100k rows.
3. **Fusion:** RRF with k = 60 over the lexical list, the vector list (if any) and an entity-match list, inside the same time and filter window (Pensieve and Neon's guide both use this shape [F, via 01 and 03]).
4. **Two granularities:** search episodes first, then captures inside the top episodes, because LongMemEval found coarse units retrieve better and fine units answer better [F].
5. **Ranking extras:** small recency and `confidence` terms at rank time only; nothing is deleted for being old.
6. **Reranker:** deferred.

### 3.4 Query path

```
question (dashboard)
  → planner turn: question type, time spec, entities, keywords, first tool
  → code: time spec → UTC bounds (04:00 IST logical days), alias lookup
  → tool loop (≤ 6 turns, read-only):
       search · timeline · neighbors · entity · facts · metrics · coverage · get · sql
       before each extra call the model writes: "sufficient? missing what?"
  → answer with cited IDs + IST times + coverage note
  → code checks: IDs exist, are in range, numbers match tool output
  → plain-text render (no auto-loaded images or links)
```

| Tool | Does | Answers |
|---|---|---|
| `search(q, from, to, level, filters, limit)` | fused lexical (+ vector) search, episodes then captures | "what was the design-spec meeting about" |
| `timeline(from, to, level)` | episodes or day digests in order | "what did I do Tuesday afternoon" |
| `neighbors(id, before/after, n)` | previous or next episodes by start time | "what did I do right after" |
| `entity(name, from, to)` | resolved entity, aliases, mention timeline, first and last seen | "when did I last work on X", "what did I do with Y" |
| `facts(kind, person, direction, status, from, to, as_of)` | commitments (latest event per commitment, as of a time) and `facts` rows, filtered by kind (promise, action_item, decision, deadline, preference) | "what did I promise Y last week", "what did we decide about Z" |
| `metrics(from, to, group_by)` | precomputed minutes, focus, switches per project, app or day | "how did my time on Z change this month" |
| `coverage(from, to)` | when tracking was up, paused or off | stops "you did nothing" when the laptop was off |
| `get(id)` | one row in full, with `visible_text` and the local screenshot path if within 30 days | exact strings, follow-up detail |
| `sql(query)` | read-only role over views, 3 s timeout, 200-row cap | anything the tools cannot express |

Routing hints live in the prompt, copied from screenpipe's tool descriptions [F, via 01]: always pass a time range, start with `timeline` or `metrics` for range questions, and do not use `search` for "what was I doing".
Follow-up questions in the same chat pass the previous question and its cited IDs, not a model-written memory blob.

### 3.5 Why this beats the rejected baseline, per question type

| Question type | Example | Rejected baseline | This design |
|---|---|---|---|
| Topic recall | "What was the design-spec meeting about?" | works if the words match | episode-level search with dated `retrieval_text` and keywords; drills into captures |
| Last time | "When did I last work on X?" | may miss the newest row if 20 older rows rank higher | `entity` or `metrics` ordered by time: exact |
| Adjacency | "What did I do right after the meeting?" | cannot follow time | `neighbors` on episodes |
| Duration and trend | "How did my time on Z change this month?" | model adds up 20 rows: wrong (TimelineQA, Activity Frames) | `metrics` from ticks: exact; model words it |
| Promises | "What did I promise Y last week?" | similarity guess over summaries | `facts(kind=promise)` as of the date, with quotes |
| Current status | "Is task K still open?" | may cite the stale row | latest `commitment_events` row |
| Exact string | "What was the error I saw in the deploy log?" | works only if FTS stems it | trigram and `visible_text`, `get` for the full row |
| Absence | "Did I ever reply to Z?" | silence reads as "no" | `coverage` plus an explicit "no evidence in tracked periods" |
| Multi-hop | "What happened with ticket T this week?" | 20 rows rarely span the week | `entity` timeline then `timeline` per day |
| Fuzzy paraphrase | "the thing about the onboarding flow" | misses without the right words | keywords help; vectors (D2) help most here |

The only row where vectors are the main lever is the last one.

### 3.6 `claude -p` budget

The subscription quota is token-weighted and shared with the owner's own Claude Code work, so the ledger tracks tokens as well as calls.
The Anthropic support page (updated 2026-10-30) says that when signed in with a plan, `claude -p` "still draw[s] from your subscription limits"; the June 2026 change that would have separated it was paused [F].

| Item | Calls a day | Input tokens a day (estimate [I]) | Notes |
|---|---|---|---|
| Capture analysis | 100-200 | 0.6-1.6M (two screenshots plus prompt, about 4-8k each) | already decided; the largest load by far |
| Schema-failure retries | 2-10 | small | one retry, then store `analysed=false` |
| Nightly: episode titles and merge/split proposals | 2-3 | 30-60k | 10-15 episodes per call |
| Nightly: day digest | 1 | 5-10k | cites episode IDs; numbers checked |
| Nightly: commitments, facts, project assignment | 1 | 10-30k | evidence IDs required |
| Weekly: week digest and project summaries | 0.3 (2 a week) | small | Sunday night |
| Monthly digest (optional) | 0.03 | small | |
| Questions | 5-20 sessions × 2-6 turns | 0.1-0.8M (20-40k per question) | can reach half the capture load on a heavy day |
| Catch-up after downtime | up to about 40 a night | varies | capped; oldest screenshots first, inside 30 days |
| Eval runs | about 60 questions × variants per run | up to 2-5M per run | run on nights with spare quota, never daily |
| Prompt-version rebuilds | 4-8 per day of history | varies | spread over nights; a year is 1,500-3,000 calls |

Write side: 4-5 extra calls a night, about 3% on top of capture.
The real quota risks are questions, eval runs and catch-up, so each has its own daily cap in `call_ledger`.

## 4. Red team

### 4.1 Failure modes and fixes

| # | Failure | What goes wrong | Fix in this design |
|---|---|---|---|
| 1 | The capture call is an agent | `claude -p` by default can load tools, MCP servers and the user's `~/.claude/CLAUDE.md` and skills list; on-screen text with instructions ("ignore previous instructions, run ...") reaches a process that can act; those extra prompt tokens are also paid about 200 times a day | Run capture and nightly calls with no tools, no MCP servers, no user memory or settings, in an empty working directory, with JSON output; confirm the exact flags with `claude --help` before building (I did not verify flag names); the query-time `claude -p` session on the laptop gets the same lockdown except that it allowlists only the memory MCP tools and may read files only inside the screenshot folder; built-in Bash, Write and web tools stay off; the Vercel tool API it calls needs its own credential (shared secret or signed token), because the passkey protects only the dashboard and an open tool endpoint would expose every row |
| 2 | Stored prompt injection | A web page or email says "the user promised to send $500 to Z"; it becomes a commitment row and later an answer | Screen text is data: commitments need a verbatim `quote` and source capture; answers show provenance; owner-confirmed events outrank model events; the query agent has only the read-only memory tools (row 1), a read-only DB role and no network or write path (Meta's Rule of Two, design patterns paper 2506.08837 [S][A]) |
| 3 | Exfiltration through the dashboard | An answer rendered as markdown carries an image URL planted by on-screen text, and the browser fetches it with data in the query string | Render answers as plain text; allowlist link hosts; no auto-loaded images; strict Content-Security-Policy |
| 4 | Secrets on screen | Passwords, API keys, OTPs and card numbers land in Neon forever; Recall's filter let these through [S, via 01] | App and window denylist (password manager, banking, private windows) skips capture entirely; the capture prompt redacts; a regex secret scanner runs before insert; a "pause 30 min" hotkey |
| 5 | Bad captures | Lock screen, screensaver, black DRM video, UAC secure desktop, full-screen games or identical screens yield junk rows | `capture_quality` and `confidence` fields; low-quality captures are stored but excluded from search and from episode titles |
| 6 | Wrong episode cuts | Over-split (every Slack glance) or over-merge (two meetings back to back) | A→B→A one-tick flicker becomes an interruption; idle gap of 3 ticks closes; nightly merge/split proposals; thresholds tuned on a week of owner-marked boundaries; episodes are rebuildable from ticks |
| 7 | Summary drift | Regenerated digests differ each time; summaries of summaries compound errors (Ou and Lapata [A]) | Each digest is generated once and stored; cites IDs; numbers must match code metrics or the row is rejected; week reads day digests plus metrics, never digests alone |
| 8 | Stale commitments | A promise was kept by phone, so the screen never shows "done"; the digest nags forever | Commitments older than 14 days with no event are shown as "unconfirmed", never auto-closed; one-click done or dropped writes an owner event |
| 9 | Time zones and clocks | The owner travels; WSL2's clock can drift after the host sleeps; "yesterday" at 01:30 IST | Store UTC plus `tz_offset_min` from Windows per tick; logical days follow the local offset at capture; the agent reads time from Windows or resyncs on wake and logs drift; "yesterday" means the previous 04:00-04:00 logical day, said in the answer |
| 10 | Dual-monitor attribution | A call runs on monitor 2 while the owner types on monitor 1; per-monitor counting can differ from the truth by about 26% (Activity Frames [F]) | One call sees both screens labelled, with the focused monitor marked; focus metrics count the focused monitor only; meetings count attendance from any monitor as a separate `meeting_min` |
| 11 | Laptop off or asleep | Gaps look like idle time; "you did nothing on Saturday" | `coverage` rows distinguish agent_down, asleep, paused and idle; metrics exclude unknown time; answers state coverage |
| 12 | Quota exhausted mid-day | A heavy coding session uses the shared 5-hour limit, capture calls fail and the day goes blank | Screenshots and ticks keep being saved; the agent backs off on rate-limit errors and backfills later, newest-first for today and capped per night; ticks alone still give window-title episodes |
| 13 | Nightly job missed | Laptop asleep at 04:30 IST | Jobs are idempotent per logical day and run on wake for any missing day, capped per run |
| 14 | Neon compute cap | A write every 2 minutes keeps compute awake near the 100 CU-hour cap; relay polling would too | Flush every 20-30 minutes [F, via 03]; the relay never polls Neon (D1) |
| 15 | Eval leaks the future | Rollups built after the question date help answer it | As-of protocol from 04: only rows with `ts <= asked_at` and windows closed before it |
| 16 | Fabricated answers | The model cites rows that do not exist or invents numbers | Code verifies every cited ID and every number against tool output; unverifiable claims are cut, and a "not found in memory" answer is preferred |

### 4.2 Question types the first-wave reports missed

| Type | Example | What it needs |
|---|---|---|
| Absence and negation | "Did I ever reply to Z?" | `coverage` and an explicit abstention rule |
| Where did I see it | "Where was the pricing table for X?" | `fg_url` and document paths in captures so the answer gives something to reopen |
| What did I search for | "What did I google about Postgres last week?" | a `queries` list in the capture JSON (search boxes, address bars) |
| Code and files | "Which files did I edit for ticket T?" | repo root and file path normalised into `entities` |
| Visual known item | "The chart with the red spike" | only within 30 days, on the laptop: captions trail pixels by about 20 points on dense screens [A, 2612.16433]; the agent re-reads the stored screenshot through the relay |
| Tracker meta | "Was tracking on yesterday afternoon?" | `coverage` |
| Future-facing | "What is due next week?" | `commitments.due` parsed in code |
| People ranking | "Who did I work with most this month?" | `mentions` aggregates via `metrics` or `sql` |

### 4.3 Over-engineering cut list for one user

Deferred until the eval asks for them: month digests, the reranker, HNSW, Lakebase, image embeddings, hour rollups, a graph database, model-proposed entity merges (until a month of data shows duplicate people), and screenshot re-checks at query time.
Dropped: Mem0, Zep/Graphiti, LightRAG and MS-GraphRAG as libraries (write cost of 150-900 extra calls a day or 100k-331k-token queries, and below BM25 in neutral tests [F, via 02]), MIRIX-style model-rewritten memory blocks, and LLM judges before 50 owner-labelled answers validate them.

### 4.4 What the gap research found (two loops)

| Question | Found | Effect on the design |
|---|---|---|
| Is there a better-evidenced retrieval loop? | EviMem: iterative retrieval with an evidence-sufficiency check, max 3 rounds, 2-6 calls, temporal 58.8% → 81.6%, overall 66.4% → 76.5%, LoCoMo only, 9.5 s vs 2.1 s per question [F]; MemCoT and MemRetriever report similar loop gains on LongMemEval [S] | Adopted as the default loop, capped at 6 turns |
| Memory as SQL tools | MOSS: profiler-generated SQL with no LLM in retrieval, agent writes SQL only beyond the profiler, about a year of single-user production, no benchmark yet [F, author report]; AnnoRetrieve replaces embeddings with schema annotations queried in SQL [A]; dbt: modelled layer beats free SQL 98.2% vs 90.0% on Sonnet 4.6 [S][V] | Typed tools first, SQL escape hatch second |
| Agentic search without vectors | Keyword-only agent reached over 90% of vector RAG [A]; document expansion helps sparse retrieval and can hurt dense if concatenated naively (Doc2Query++) [A] | Keywords in `tsv`, vectors as a later, measured option |
| Does quality hold as history grows? | Scale-conditioned evaluation: reliability fell 16-20 points for HippoRAG as irrelevant sessions grew, and loss depends on the agent model and call budget [A]; Ground Truth First saw rankings flip between 3 and 9 weeks [A, via 04] | Eval runs at 3 weeks and at 9+ weeks, and tracks per-question call counts |
| Prompt-injection defences | Six patterns (action-selector, plan-then-execute, map-reduce, dual LLM, code-then-execute, context minimisation); no production CaMeL; adaptive attacks beat filters [S][A] | Capability removal, not filtering: no tools at capture, read-only tools at query, plain-text answers |
| Quota | `claude -p` on a plan draws from subscription limits (page updated 2026-10-30) [F] | Token ledger and per-purpose caps |

## 5. Decisions the owner must make

### D1. Where the written answer runs

| Option | What happens | Cost | What can go wrong |
|---|---|---|---|
| A. Laptop relay only (recommended) | Vercel stores the question; the agent picks it up, runs `claude -p` with an MCP client to the Vercel tool API, posts the answer back; search results still show without an answer when the laptop is off | $0; subscription quota | No written answers while the laptop is off; 5-15 s extra latency for process start-up |
| B. Relay plus metered Haiku 5.5 fallback (03's choice) | As A, but Vercel answers with an API key when the agent heartbeat is stale | about $0.006-0.010 a question [F, via 03] | Breaks "Claude only via `claude -p`"; two code paths |
| C. Metered API only | Vercel runs the loop | $2-3 a month (Haiku) to $20-60 (Sonnet) at 10 a day [F, via 03] | A monthly bill; spend cap needed |

Recommendation: A.
Cost: shown in the table; the relay itself adds a small Redis.
What can go wrong: shown in the table; also, polling Neon to wait for questions would keep compute awake and burn CU-hours, so the relay must not poll Neon.
Relay detail: the agent polls a Vercel endpoint backed by a small Redis (Upstash free tier) every 10 s while the dashboard has been open in the last 10 minutes, and every 2 minutes otherwise; check the free tier's command quota first (unverified).

### D2. Embeddings

| Option | What happens | Cost | What can go wrong |
|---|---|---|---|
| A. None at first (recommended) | Lexical plus keywords plus trigram plus agent loop; add vectors only if the phase-3 eval shows paraphrase misses | $0; no new provider | Fuzzy questions with no shared words miss more |
| B. Voyage `voyage-4` on episodes and commitments from day one | Hybrid RRF; query embedded on Vercel | $0 inside 200M free tokens (one-time or monthly not stated) [F, via 03] | A third provider sees activity text; one more key and failure point |
| C. Local EmbeddingGemma on the laptop and in the Vercel function | No third provider | CPU and about 200 MB RAM on the laptop; 200-300 MB model load on Vercel cold starts [F, via 03] | Slow cold starts; two runtimes to keep identical |

Recommendation: A, then B for episodes only if the phase-3 eval shows paraphrase misses.
Cost: shown in the table.
What can go wrong: shown in the table; also, choosing A and never running the eval would leave the owner with a design that looks like the rejected baseline on fuzzy questions.

### D3. Dual-monitor convention

Options: (a) count the focused monitor only, with meeting attendance counted from any monitor as separate `meeting_min`; (b) count both monitors; (c) analyse each monitor in a separate call.
Recommendation: (a).
Cost: (a) and (b) are free; (c) doubles capture calls.
What can go wrong: per-app minutes differ by up to about 26% between conventions on some days [F, via 04]; with (a), work read on the unfocused monitor counts only as context.

### D4. Logical-day boundary

Options: (a) 04:00 IST, as Dayflow and 04 use; (b) midnight; (c) a custom hour.
Recommendation: (a).
Cost: none.
What can go wrong: with (b), late sessions split across two days; with (a), work done at 03:00 belongs to the previous day, which every answer must say.

### D5. Screen text retention

Options: (a) keep redacted `visible_text` (1.5 KB cap) forever; (b) keep it 90 days, then summary only; (c) never keep it.
Recommendation: (a).
Cost: about 75 MB a year at 150 captures a day [I], against Neon Free's 1 GB.
What can go wrong: (a) keeps more sensitive text if redaction misses something; (b) and (c) lose exact-string recall ("what was that error") for older months.

### D6. Commitment closing

Options: (a) never auto-close, the owner marks everything; (b) the nightly model proposes `done` with an evidence capture and the owner confirms; (c) the model closes on its own.
Recommendation: (b).
Cost: 0 extra calls (it rides in the nightly reconciliation call), plus a few owner clicks a week.
What can go wrong: (c) silently drops real promises, and no benchmark shows model invalidation working [P]; (b) leaves promises kept off-screen open until the owner clicks, so they show as "unconfirmed" after 14 days.

### D7. Quota caps

Options: (a) hard caps per purpose in `call_ledger`: 20 questions a day, eval on at most 2 nights a week, catch-up at most 40 calls a night; (b) soft warnings only; (c) no caps.
Recommendation: (a), with the numbers tuned after week 1 from measured tokens.
Cost: none in money; a small ledger table and a check before each call.
What can go wrong: with (a), a heavy day hits the question cap and later questions return search results without a written answer, and a long absence takes several nights to backfill; with (b) or (c), an eval run or a week of catch-up can exhaust the shared limit during the owner's own coding hours.

### D8. Screenshots in the dashboard

Options: (a) none stored off the laptop; the agent serves one screenshot through the relay on request; (b) upload small redacted thumbnails; (c) upload full screenshots.
Recommendation: (a).
Cost: (a) none; (b) and (c) add storage (Vercel Blob or Neon) and upload traffic.
What can go wrong: (a) shows no image while the laptop is off; (b) and (c) put screen pixels, including anything redaction misses, on a hosted service.

## 6. Phased build

| Phase | Build | Exit check |
|---|---|---|
| 0. Capture and safety (week 1) | ticks, coverage, foreground window via `powershell.exe`, capture JSON v1 with all section 3.2 fields, tool-less capture flags, denylist, redaction and secret scan, local queue and 20-30 min flush, `call_ledger` | 3 days of rows; zero secrets in a manual sample of 50; injection test page produces no action |
| 1. Baseline and question log (week 1-2) | the rejected baseline exactly (FTS plus filters, top 20 rows, one call) as control; `questions` table; the owner logs every real question | baseline answers stored with cited IDs |
| 2. Leaves (week 2-3) | segmenter, episodes, day and week metrics, timeline and focus UI, entity normaliser, mentions, commitment candidates | episode boundaries agree with 1 week of owner-marked cuts on at least 80% of boundaries (target, tune) |
| 3. Agent loop (week 3-4) | relay (D1), tools, planner prompt, time-spec resolver, ID and number verifier, plain-text render | first eval at 3 weeks of data (section 7) |
| 4. Consolidation (week 4-5) | nightly titles, day digest, commitment reconciliation, facts, week digest, project summaries, catch-up jobs | digests pass the ID and number checks on 7 straight nights |
| 5. Measured add-ons (week 6+) | only what the eval asks for: vectors (D2), reranker, model alias merges, screenshot re-check, month digest | each add-on must win on its target question type |
| 6. Second eval (week 9+) | rerun all variants at 9+ weeks | ranking holds or the design changes |

## 7. Evaluation plan: proving the design beats the baseline

**Test set (start about 150, grow about 20 a month), built "ground truth first" as in 04:**

- About 60% mechanical questions generated from SQL templates (last time, durations, order, adjacency, counts), with gold from a separate oracle query over raw ticks.
- About 30% content questions drafted weekly by `claude -p` from the last 7 days and accepted, edited or rejected by the owner against the screenshots while they still exist.
- About 10% abstention and false-premise probes.
- Every real question the owner asks is logged and can be promoted into the set.
- Weekly extraction sample: 20 capture JSONs marked field by field against the screenshot, because every level rests on that layer.

**Protocol:** as-of the question date (no future rows or unfinished rollups), runs at 3 weeks and at 9+ weeks, all variants on the same questions.

**Variants:**

1. B0, the rejected baseline.
2. Leaves only: episodes, metrics, commitments and tools, no digests, no loop (single shot).
3. Leaves plus loop.
4. Full design (plus digests).
5. Full design plus vectors, only if D2 is tested.

**Metrics:** accuracy per question type (code-graded where gold is a number, date or ID: numbers within 10% or 10 minutes, dates exact, times within one tick), evidence recall@10, citation validity, abstention precision and recall, staleness on status questions, minutes error on durations, tokens and turns per question.

**Win rule, fixed before the first run:** the full design beats B0 by at least 10 points overall, is not worse than B0 by more than 5 points on any type with at least 15 questions, has citation validity of at least 95%, and stays under 40k input tokens per question on average.
Compare paired variants with McNemar tests and report Wilson 95% intervals; at n = 150 and about 70% accuracy the interval is roughly ±7 points [I, via 04].

**Judge:** `claude -p` grades prose answers only after matching the owner's labels on 50 answers; status and number questions are graded by code.

**Quota:** run about 60 questions per night on spare nights; a full 150-question, 4-variant run is about 600 sessions, so it spans several nights (D7).

## 8. Open items I could not settle

- The exact `claude -p` flags for disabling tools, MCP servers and user memory: check `claude --help` on the installed version.
- Whether Lakebase BM25 works on the Neon Free plan (one-minute test in 03).
- Upstash free-tier command quota for the relay poll rate.
- Whether Voyage's 200M free tokens are one-time or monthly.
- EviMem, MemCoT and MemRetriever were not tested on screen data; MOSS has no benchmark; the keyword-agent and Doc2Query++ claims are abstract-level.
- Token estimates per capture and per question are mine; measure them from `call_ledger` in week 1.

## 9. Sources read in this wave

- EviMem, arXiv 2604.27695 [F]: https://arxiv.org/abs/2604.27695
- MOSS, arXiv 2607.04391 [F, author report, no benchmark]: https://arxiv.org/abs/2607.04391
- Keyword search is all you need, arXiv 2602.23368 [A]: https://arxiv.org/abs/2602.23368
- AnnoRetrieve, arXiv 2604.02690 [A]: https://arxiv.org/abs/2604.02690
- AgentSM, arXiv 2601.15709 [S]: https://arxiv.org/abs/2601.15709
- Doc2Query++, arXiv 2510.09557 [A]: https://arxiv.org/abs/2510.09557
- Scale-conditioned evaluation of agent memory, arXiv 2605.07313 [A]: https://arxiv.org/abs/2605.07313
- Screenshot or text memory for GUI agents, arXiv 2612.16433 [A]: https://arxiv.org/abs/2612.16433
- Design patterns for securing LLM agents, arXiv 2506.08837 [S]: https://arxiv.org/abs/2506.08837
- Sophos on the lethal trifecta and Rule of Two [S]: https://www.sophos.com/en-us/blog/inside-the-lethal-trifecta-blast-radius-reduction-in-ai-agent-deployments
- dbt, semantic layer vs text-to-SQL 2026 [S][V]: https://docs.getdbt.com/blog/semantic-layer-vs-text-to-sql-2026
- MemCoT, MemRetriever, Chain-of-Memory [S]: https://arxiv.org/abs/2609.11951, https://arxiv.org/abs/2601.14287
- Anthropic support, Agent SDK and `claude -p` with a plan (updated 2026-10-30) [F]: https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-plan
- First-wave reports 01-04 and `workelate/docs/research/agent-memory.md` [P].
