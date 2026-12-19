# 04: Temporal and hierarchical activity memory, and how to evaluate it

Research date: 2026-12-19.
Angle: how to structure activity memory over time (captures, episodes, days, weeks, projects, entities, commitments), how to consolidate it within the `claude -p` budget, and how to test it on the owner's own data.

## Evidence labels

- **[F]** read through the fetched HTML or abstract page, with details pulled from the body (the fetch tool hands back a model's summary of the page, so treat numbers as close to the source but check them before quoting them in a decision).
- **[A]** abstract or landing page only.
- **[S]** search snippet or secondary write-up only.
- **[P]** prior in-house research (`workelate/docs/research/agent-memory.md` and its notes), which carries its own labels.
- **[I]** my inference.

## Answer in one paragraph

Build the memory as a time hierarchy in plain Postgres tables: capture → episode → day → week, plus project, entity and commitment tables that hang off the same leaves.
Rollups route and leaves answer.
Episode, day and week summaries exist to find the right captures and to answer broad questions, but every answer cites capture or episode IDs, and every summary row stores the IDs it was built from.
Episode boundaries, durations, focus metrics and "when did I last" dates are computed in SQL, never by the model.
The model writes episode titles, day and week digests, entity merges and commitment status changes in a nightly batch of about 4-9 `claude -p` calls, which adds roughly 2-9% to the 100-200 per-capture calls already spent.
Evaluate on the owner's own data with a test set whose answers for time, count and order questions come from SQL by construction, plus owner-checked content questions, run "online" (only data up to each question's date), and compare against the rejected FTS-plus-20-rows baseline instead of dismissing it.

## Why "rollups route, leaves answer"

Five independent results point the same way.

1. Activity Frames (arXiv 2608.05784) [F] compiles a single user's screen-capture stream deterministically into typed episodes with evidence pointers to raw rows.
   On 64 questions about a day plus 16 absent-fact probes, an agent reading the frame block scored 98.4% (Wilson 95% CI 91.7-99.7%).
   An LLM-written summary of the same day scored 66.1% with Sonnet 4.5 and 80.4% with Opus 4.5, and raw rows scored 82.1% and 91.1%.
   The summary's main failure was magnitude: Sonnet answered time questions at 7.1% and had a 135.7% mean error on the dominant app's minutes, against 7.3% for the frames.
   Three regenerations of the summary gave three different texts every day; the frame block was byte-identical.
   Caveats the paper states: one user, one machine, one pass, and the frame block hands the agent pre-computed durations, so part of the gap is "was the arithmetic done for it".
   That caveat is the lesson: do the arithmetic in code.
2. LifeDialBench (arXiv 2604.11182) [F] tested memory systems on 7-day and 1-year lifelog dialogue.
   Methods that keep raw text (RAG 46.18, A-Mem 49.54 open-ended on LifeMem with qwen-plus) beat methods that keep only compressed facts or summaries (MemOS 39.88, Mem0 20.20).
   Temporal questions were the weakest type for every method (RAG 37.14, Mem0 15.18), which the authors call a universal bottleneck.
3. LongMemEval (arXiv 2410.10813) [F] found that storing summaries or facts as the retrieval value generally hurt QA, while using extracted facts as extra index keys on the raw value raised recall@k by 9.4% and accuracy by 5.4% on average.
   Time-range filtering of the query raised recall on temporal questions by 11.3% (rounds) and 6.8% (sessions), but only when a strong model extracted the time range.
4. TiMem (arXiv 2601.02845) [F] builds the hierarchy this project wants (segment, session, daily, weekly, profile).
   Its own ablation shows the upper levels alone are weak: levels 2-5 without leaves scored 57.08 on LoCoMo, against 73.18 for leaves with hierarchical recall and 75.30 for the full tree.
   On LongMemEval-S, leaves with flat recall scored 57.40 and leaves with hierarchical recall 72.40, so the hierarchy's main value is as a routing index over leaves.
5. Ou and Lapata (arXiv 2502.00977) [A] show that recursive hierarchical merging amplifies hallucinations, and that grounding each merge in source passages or citations reduces it.
   VeriTrail (arXiv 2505.21786) [S] adds that in multi-step generation, errors must be traced through intermediate outputs, not only the final one.

[I] So summaries are keys and maps, not the record.
An answer that rests on a summary alone is a known failure mode for exactly the questions the owner listed ("how long", "when", "what right after").

## What transfers from the prior in-house research

The prior design (`workelate/docs/research/agent-memory.md`) [P] was for an exact, hash-graded, multi-tenant task, so only part of it transfers.

- **Does not transfer: "no LLM in the write path".** The per-capture Sonnet extraction is a fixed decision, so the leaf is already model-written.
  The goal shifts from determinism to traceability: every derived row points back to the capture rows it came from.
- **Does not matter here:** byte-stable hashes, multi-tenant isolation and retraction guarantees.
  There is one user and no grading by hash.
- **Transfers: compute time in code.** The prior notes' evidence that models are weak at date arithmetic and supersession (STALE, MEME, StaleBench, GeoTemp) [P] is the same reason Activity Frames wins on time questions.
- **Transfers: supersession by pointer.** Task and commitment status changes become append-only events with `valid_from` and `valid_to`, and "current status" is a query, not a model judgement.
  MemStrata [P, abstract only in the prior notes] reports stale answers near 0% with deterministic supersession.
- **Transfers: show dates to the reader.** StaleBench [P] found that showing dates and resolving entities recovered most reader errors.
- **Transfers: as-of filtering, now for evaluation.** Asking each test question "as of" its date, with later data hidden, is the online protocol LifeDialBench recommends (see the evaluation section).
- **Transfers: benchmark scepticism.** Vendor numbers differ by up to 45 points for the same benchmark [P], so this design takes structure from papers and decides on the owner's own test set.

## Proposed data model

All tables live in Neon Postgres.
Times are UTC `timestamptz` in data; the dashboard shows IST.
Every derived row carries `source_ids` (the child IDs it was built from), `prompt_version`, `model` and `built_at`, so it can be rebuilt and audited.

### Level 0: `captures` (the leaf, kept forever)

- One row per capture tick, including ticks that were not analysed: `id`, `ts`, `monitor`, `fg_app`, `fg_window_title`, `fg_url` (if the agent can read it), `idle` (bool), `changed` (bool), `analysed` (bool), `screenshot_path` (local, expires after 30 days).
- For analysed ticks, the Sonnet JSON as `jsonb` (activity title, apps, documents/URLs, tasks, people, action items), plus a generated `tsvector` for full-text search.
- Written by: the WSL agent, every 2 minutes, with the existing 100-200 model calls a day.
- Why unanalysed ticks are stored: dwell and focus time must come from all ticks, or long steady work (which produces unchanged screens and no model call) is undercounted [I].
- Why the JSON is the leaf, not the screenshot: screenshots are deleted after 30 days, summaries are kept forever.
  Any correction that needs pixels (re-reading a capture to fix a wrong episode) only works inside 30 days, so nightly and weekly consolidation must run well inside that window.
  After 30 days, any rebuild can use only the capture JSON, so it must be stored in full, never trimmed [I].
- Cheap boundary hint at no extra call: include the previous capture's activity title in each capture prompt and add two output fields, `same_activity_as_previous` (bool) and `project_guess` (string).
  This uses the call already being made.

### Level 1: `episodes` (sessions of one activity)

- Fields: `id`, `start`, `end`, `active_min` (from ticks, code), `wall_min`, `key` (project or app plus site or document), `capture_ids`, `interruptions` (list of short excursions with their minutes), `title` and `summary` (model, nightly), `project_id`, `kind` (maker, meeting, communication, browsing, idle; rule-based from app plus model hint).
- Written by: deterministic SQL or Node segmentation, run every few minutes or at night, then a nightly model pass that writes titles and may only merge or split.
- Segmentation rules, adapted from Activity Frames [F] to a 2-minute sample rate:
  - A new episode starts when the key changes and the new key holds for at least 2 consecutive ticks, or when `same_activity_as_previous` is false and the key also changed.
  - An idle gap of at least 3 ticks (about 6 minutes, tune on data) closes the episode.
  - A→B→A with B lasting 1 tick is merged into A, with B recorded as an interruption (Activity Frames uses 20 seconds at about 30-second sampling; a 20-second flicker cannot be seen at 2 minutes).
  - Dwell per tick is capped at the sample interval, so a stalled agent does not credit hours.
  - Dual monitors: count the focused monitor (foreground window) for focus metrics, and keep the other monitor's capture as context only.
    Activity Frames reports a 26% gap between per-monitor counting and its oracle on one day, so one convention must be fixed and written down.
- Evidence for rule-based segmentation plus a smoothing pass:
  - Shen, Li and Dietterich (IJCAI 2007) [S] found that per-window task predictions give far too many false task switches, and that smoothing over time (Viterbi with a switch cost) worked best.
  - FOCAL (arXiv 2604.19541) [F] routes desktop actions to task IDs with one metadata-only planning pass per session and handles A→B→A interruptions (task accuracy 0.81 against 0.03 for a naive baseline), while cutting vision calls by 72.3%.
  - Event Segmentation Theory [S] places boundaries where prediction error spikes, and a 2025 eLife study by Nguyen, Etzel, Bezdek and Zacks [S] found prediction uncertainty fits human boundaries better; EM-LLM (arXiv 2407.09450) [S] uses model surprise for boundaries and refines them with a similarity graph.
    [I] For this product, the cheap surprise proxy is "key changed and the model says it is a different activity", which the capture call already provides; token-level surprise is not available through `claude -p`.

### Level 2: `days`

- Fields: `date` (IST day running 04:00 to 04:00, so late sessions stay in one day), code metrics (active minutes, focus %, context switches, maker vs meeting minutes, minutes per project), `digest` (model text), `open_loops_snapshot` (IDs), `source_ids` (episode IDs).
- Written by: SQL for metrics at day close, then one nightly model call for the digest.
- The digest prompt gets the day's episode titles and short summaries with IDs plus the code metrics, and must cite an episode ID for every claim; a code check rejects unknown IDs and any number that does not match the metrics.
- Evidence: TiMem's daily level [F]; Generative Agents' reflections cite the numbered memories they rest on, "insight (because of 1, 5, 3)" [F]; Ou and Lapata's grounding fix [A].

### Level 3: `weeks`

- Same shape as days, with `source_ids` pointing at day rows and at the top episodes.
- Written by: SQL metrics, then one model call on Sunday night (IST).
- The week prompt gets day digests plus code-computed week-over-week deltas, not a summary of summaries alone, to limit compounding.

### Projects: `projects` and `project_periods`

- `projects`: `id`, `name`, `aliases`, `repo_paths`, `ticket_prefixes`, `status`, `summary` (model, refreshed weekly for active projects), `source_ids`.
- Episodes get `project_id` by rules first (repo path, ticket key, document folder, URL host), then by the nightly model call for the rest.
- "How did my time on project Z change this month" is answered by SQL over `episodes.active_min` grouped by week; the model only writes the sentence around the numbers.
- This replaces TiMem's "profile" level, which is about personality and does not fit a work tracker [I].

### Entities: `entities`, `entity_aliases`, `mentions`

- `entities`: `id`, `type` (person, document, repo, ticket, url, meeting), `canonical_name`, `first_seen`, `last_seen`.
- `entity_aliases`: `alias`, `entity_id`, `source` (rule or model), `valid_from`.
- `mentions`: `capture_id`, `episode_id`, `entity_id`, `role` (author, attendee, recipient, subject), `ts`.
- Written by: deterministic normalisation at capture time (canonical URLs, repo roots, ticket regexes, file paths), then a nightly model call that proposes merges of person aliases ("Sam", "Samantha K.", "skumar@") with evidence capture IDs; merges are stored as alias rows, never as rewrites, so a bad merge is one row to undo.
- An entity timeline ("when did I last work on X", "what did I do with Y") is a query over `mentions` joined to `episodes`, ordered by time.
- Graph or tables:
  - No paper found compares a temporal knowledge graph with relational tables for one user [S].
  - Graphiti/Zep needs about six model stages per ingested episode [P], which at 100-200 captures a day would multiply the call budget several times.
  - The Postgres memory paper post-graph-rag (arXiv 2612.14093) [A] argues bi-temporal relational storage suffices and reports single-author numbers only.
  - Counterpoint: Ground Truth First (arXiv 2607.21962) [A] reports that rankings of memory designs flip with history length; a budgeted curated memory led at 3 weeks but its recall of evicted content fell from 96% to 72% by 9 weeks, while a provenance-typed graph rose to 90%.
  - [I] Recommendation: tables with typed edges (`mentions`, `entity_aliases`, `commitment_events`) and recursive CTEs, which give a provenance-typed graph inside Postgres without a graph database.
    Re-test at 3 and 9+ weeks of the owner's data, because of the crossover result.

### Commitments and open loops: `commitments` and `commitment_events`

- `commitments`: `id`, `text`, `owner` (me or entity), `counterparty_entity_id`, `due` (parsed in code from the model's date phrase plus the capture's timestamp), `source_capture_id`, `quote` (verbatim span from the capture JSON).
- `commitment_events`: `commitment_id`, `event` (opened, done, superseded, dropped, snoozed), `ts`, `evidence_capture_id`, `by` (rule, model, owner).
- Current status = latest event per commitment, computed in SQL; history is kept for "what did I promise Y last week" as of last week.
- Written by: candidate action items come free from the capture JSON; the nightly call dedupes candidates against open commitments and proposes "done" events when a later capture shows the work (sent email, merged PR, closed ticket), each with an evidence capture ID.
- The owner can confirm or dismiss in the dashboard, and that writes an event with `by = owner`, which outranks model events.
- Evidence: there is no LLM-era research paper on commitment tracking that I found.
  Older work defines commitments and conditional commitments in email (ACL 2008 [S], Smart-To-Do arXiv 2005.06282 [S]).
  Practitioner write-ups [S] report that extracting from a summary instead of the source dropped action-item recall to 71%, with conditional promises, numbers said once and self-assigned asides as the usual misses; a Cisco paper (arXiv 2604.21345) [S] lists unsupported additions and role confusion in meeting summaries.
  [I] So extraction runs on each capture's JSON (close to source), and the quote field makes every commitment checkable.

### Retrieval over the hierarchy (outline only; other researchers cover ranking)

- Parse the question's time range and entities in code where possible (dates, "last week", "Friday" resolved against IST), and fall back to the model for the rest; LongMemEval found time-range filtering helps only with a strong extractor [F], which Sonnet should be, but test it.
- Route: aggregate and duration questions go to SQL over episodes and days; "what was X about" goes to episodes and captures; "what did I promise" goes to commitments; "when did I last" goes to mentions.
- Recall leaves (captures, episodes) by full-text and filters, add their parent day and week rows as context, then have the model answer from leaves with IDs and dates shown.
  This is TiMem's hierarchical recall [F] with SQL instead of a planner call where possible.
- "What did I do right after" is a neighbour query on `episodes` ordered by `start`, which EM-LLM's contiguity retrieval also uses [S].
- Recency weighting only at ranking time, not by deleting data; Generative Agents used an exponential decay of 0.995 per hour since last access plus importance and relevance, all weighted 1 [F].

## Consolidation schedule and `claude -p` budget

Everything below runs on the laptop, where `claude -p` lives, after the day closes, and again on Sunday night for the week.
Use a 04:00 IST day boundary and run the nightly job just after it, so late sessions are not split at midnight and the job does not run while the owner is still working.

| Job | When | Model calls | Input | Output |
|---|---|---|---|---|
| Per-capture extraction (existing) | every changed, non-idle tick | 100-200/day | screenshot(s) + previous title | capture JSON + boundary hint |
| Segmentation and metrics | every few minutes, SQL/Node | 0 | ticks | episodes, metrics |
| Episode titles and merge/split proposals | nightly | 2-4 (about 10-15 episodes per call) | episode capture JSON with IDs | titles, summaries, project guesses, merge/split proposals |
| Day digest | nightly | 1 | episode titles + metrics | digest with episode citations |
| Entities and commitments reconciliation | nightly | 1-2 | new mentions, new action items, open commitments, recent captures | alias merges, commitment events, with evidence IDs |
| Week rollup and project summaries | Sunday | 1-3 per week | day digests, week metrics | week digest, project summaries |
| Re-check against screenshots | nightly, only for flagged items | 0-2 | screenshot + disputed row | correction or confirm |

Write side: about 4-9 extra calls per day, or roughly 2-9% on top of 100-200 capture calls (4/200 at best, 9/100 at worst).
TiMem reports its hierarchy cost 25-30% more consolidation calls than leaves alone [F]; this design is cheaper because the leaf extraction already exists and episode boundaries cost nothing.
Read side: 1-2 calls per question (one answer call, plus a parse call when code cannot resolve the time range).
At 10-20 questions a day that is 10-40 calls, which may cost more than the rollups.
Letta's sleep-time paper (arXiv 2504.13171) [A] reports about 5x less test-time compute for the same accuracy when work is moved before the query, and Anthropic's "components of agent memory" post [F] recommends offline consolidation that checks notes against transcripts and keeps the always-loaded layer small; the nightly batch follows both.

## Avoiding compounding summary errors

- Every derived row stores `source_ids`; code checks that every ID cited in a model output exists, belongs to the right day, and that any number the model writes matches the code metric (else the row is rejected and retried once, then stored with a flag).
- Rollups are built from the level below plus code metrics, never from summaries alone; the week call gets day digests and metrics, and answers go back to leaves.
- Rows are rebuildable: with `prompt_version` stored, a better prompt can rebuild all episode titles and digests from the capture JSON, at about 4-8 calls per day of history (a year is about 1,500-3,000 calls, so spread it over nights).
- No forgetting of summaries or capture JSON; "forgetting" is only the 30-day screenshot expiry plus recency weighting at query time.
  Anthropic's post warns that memory drifts as the environment changes [F]; here, stale project summaries are rebuilt weekly from the latest episodes.
- Owner corrections are events that outrank model output, never edits that erase history.

## Evaluation plan

### Build the test set "ground truth first"

Ground Truth First (arXiv 2607.21962) [A] argues for defining facts before generating questions, so the answer keys are correct by construction; LoCoMo's audit found 6.4% wrong keys when keys were extracted after the fact [P].
On real data, the equivalent is to generate questions from SQL over the owner's tables.

1. **Mechanical questions (about 60% of the set).**
   Templates filled from the database with exact answers: "When did I last open repo R?", "How many minutes did I spend on project Z in week 48 vs week 49?", "What did I do right after the meeting with title T on date D?", "Which app took most of my time on D?".
   Gold comes from SQL over ticks and episodes, so these test the memory system, not the model's arithmetic; but if the same tables feed both answers and gold, add a separate oracle query over raw ticks for durations, as Activity Frames did (median 0.9-minute agreement) [F].
2. **Model-drafted content questions with owner review (about 30%).**
   A weekly `claude -p` job samples episodes and commitments from the last 7 days and drafts questions with evidence capture IDs ("What was the design-spec meeting about?", "What did I promise Y?").
   The owner accepts, edits or rejects each one against the screenshots, not only the capture JSON, because the same JSON feeds both the draft and the answer and an extraction error would pass unseen.
   That is why content gold is built weekly, while screenshots still exist.
   LongMemEval found model-drafted questions lacked depth and needed human rewriting [F].
3. **Abstention probes (about 10%).**
   Questions about projects, people or meetings that never appear, and false-premise versions of real questions ("What did I promise Y on Tuesday?" when nothing was promised); Activity Frames used 16 absent-fact probes alongside 64 questions [F], LongMemEval used 30 false-premise questions [F].

4. **Extraction accuracy sample.**
   Each week the owner marks about 20 capture JSON records field by field (title, apps, documents, people, action items) as right or wrong against the screenshot.
   Every level rests on this layer and nothing else in the plan measures it.

Target size: about 150-200 questions to start, growing by about 20 a month.

### Question taxonomy

| Type | Owner example | Modelled on | Gold source |
|---|---|---|---|
| Known item (LSC style) | "Find the moment I saw the pricing table for X" | Lifelog Search Challenge known-item search | capture ID, owner-picked, within the 30-day screenshot window |
| Single-episode recall | "What was the design-spec meeting about?" | LongMemEval IE, LoCoMo single-hop, LifeDialBench QT1-2 | owner-reviewed, evidence IDs |
| Temporal point | "When did I last work on X?" | LongMemEval TR, LifeDialBench QT4 | SQL on mentions |
| Temporal order or adjacency | "What did I do right after the meeting?" | LoCoMo temporal, EM-LLM contiguity | SQL on episodes |
| Multi-session | "What happened with ticket T across the week?" | LongMemEval MR, LoCoMo multi-hop | owner-reviewed, several IDs |
| Aggregation and trend | "How did my time on project Z change this month?" | LongMemEval MR (aggregation), Activity Frames duration questions | SQL |
| Knowledge update | "What is the current status of task K?" (opened Monday, closed Thursday) | LongMemEval KU, StaleBench | `commitment_events` |
| Commitments | "What did I promise Y last week?", "What did I leave unfinished on Friday?" | no public benchmark; own category | `commitments` as of date, owner-checked |
| Abstention | "What did I discuss with Z?" (never met) | LongMemEval ABS, Activity Frames absent-fact probes | by construction |
| As-of | "On 2 Dec, what were my open loops?" | prior research's as-of rule [P] | `commitment_events` filtered by date |

### Protocol

- **Online, as of the question date.** Each question has an `asked_at`, and the system may use only:
  - captures and episodes with `ts <= asked_at` (an episode still open at `asked_at` is cut at that time);
  - day and week rows whose window closed before `asked_at` (a week row built on Sunday must not answer a Wednesday question);
  - entity alias rows with `valid_from <= asked_at`;
  - commitment events with `ts <= asked_at`.
  Without this rule the hierarchy variant sees the future and gets an unfair edge over the baseline.
  LifeDialBench found offline evaluation leaks future information (AUROC 0.64-0.68 between retrieving future memories and being correct) and that Mem0's offline accuracy fell to 34.91% on items it got right online [F].
- **Horizons.** Run at 3 weeks and again at 9+ weeks of data, because Ground Truth First found architecture rankings flip with history length [A].
- **Variants (ablations on the same questions).**
  1. The owner's rejected baseline: Postgres FTS plus filters, top 20 dated rows, one Claude call.
  2. Leaves only (captures and episodes with SQL routing, no day or week rows).
  3. Leaves plus hierarchy (this design).
  4. Hierarchy only (summaries without leaves), expected to lose on time questions, as in TiMem and Activity Frames.
  The baseline must be beaten on these numbers, not assumed beaten.

### Metrics

- **Answer accuracy per question type**, graded by code where the gold is a number, date or ID (numbers within 10% or 10 minutes, dates exact to the day, times within one tick), and by an LLM judge for prose.
- **Known-item rank**: mean reciprocal rank of the gold capture ID, the usual measure for known-item search.
- **Extraction accuracy** of capture JSON fields from the weekly owner sample.
- **Evidence recall@k and precision** on cited capture or episode IDs, which is cheap because every gold item has evidence IDs; LongMemEval reports recall@k and NDCG@k alongside accuracy [F].
- **Citation validity**: share of cited IDs that exist, are in the time range and support the claim.
- **Abstention precision and recall**: correct "I don't know" on probes, and wrong "I don't know" on answerable questions.
- **Staleness rate** on knowledge-update and commitment questions: share of answers that give a superseded status.
- **Time error** in minutes for duration questions.
- **Cost**: model calls and input tokens per question, and nightly calls per day.
- **Uncertainty**: report Wilson 95% intervals; at n = 150 an accuracy near 70% has an interval of roughly ±7 points, so compare variants with paired McNemar tests on the same questions [I].

### Judge

- Use `claude -p` as the judge with the gold answer and evidence text, and validate it on about 50 owner-labelled answers before trusting it; published memory-QA judges reached 96-99% agreement on about 100-300 items [S], LongMemEval's GPT-4o judge over 97% [F].
- Known risk: reference-based judges can ignore a reference that conflicts with what they expect, which matters most for knowledge-update questions [S]; grade those by code where possible.
- The same model family answering and judging may favour itself; the owner-labelled sample is the check.

## Open questions

1. `claude -p` runs on the laptop, so a recall question from the Vercel dashboard cannot call it directly.
   Options: a relay from the dashboard to the laptop (answers only when the laptop is on), or SQL retrieval on Vercel with model synthesis queued on the laptop.
   This decides whether "memory search" works when the laptop is off.
2. Subscription quota limits for `claude -p` were not checked here.
   The 4-9 nightly calls are small, but one full evaluation run is about 200 questions × 4 variants × 2 calls, about 1,600 calls before judge calls, which equals 8-16 days of capture volume.
   To stay inside quota, run all variants on a fixed subset of about 60 questions per run, grade by code wherever possible, and spread full runs over several nights.
3. Episode thresholds (key hold of 2 ticks, idle gap of 3 ticks, 1-tick flicker) are guesses for a 2-minute rate; tune them on a week of owner-labelled boundaries.
4. Focused-monitor counting versus both-monitor counting changes focus metrics by up to about a quarter on some days (Activity Frames saw 26%); the owner should pick one.
5. Embeddings: `claude -p` has no embedding endpoint and Gemini is ruled out, so semantic recall needs either a small local embedding model or FTS plus model-generated keywords per episode (LongMemEval's key expansion); this overlaps the retrieval researcher's scope.
6. Whether entity resolution for people needs more than alias rows plus nightly proposals; test by counting duplicate people after a month.
7. Commitment extraction has no published accuracy for this setting; measure precision and recall on two weeks of owner-labelled captures before trusting "open loops" in the digest.
8. Whether to rebuild old rollups when prompts improve, given the quota cost.
9. Level 0 assumes the agent records the foreground app, window title and URL on every tick, including unanalysed ones.
   From WSL this needs a call into Windows (for example through `powershell.exe`), and the fixed decisions do not say the agent does it.
   Fallback: unanalysed ticks inherit the key of the last analysed capture, which makes segmentation and the focused-monitor rule coarser.
10. Whether a graph-shaped query (people → meetings → documents → commitments) ever needs more than recursive CTEs; Ground Truth First's 9-week result is the main reason to keep checking.

## Sources

- Activity Frames, arXiv 2608.05784 [F]: https://arxiv.org/abs/2608.05784
- LifeDialBench, arXiv 2604.11182 [F]: https://arxiv.org/abs/2604.11182
- LongMemEval, arXiv 2410.10813 [F]: https://arxiv.org/abs/2410.10813
- TiMem, arXiv 2601.02845 [F]: https://arxiv.org/abs/2601.02845
- SegTreeMem, arXiv 2606.04555 [A]: https://arxiv.org/abs/2606.04555
- Context-aware hierarchical merging (Ou and Lapata), arXiv 2502.00977 [A]: https://arxiv.org/abs/2502.00977
- VeriTrail, arXiv 2505.21786 [S]: https://arxiv.org/abs/2505.21786
- Generative Agents, arXiv 2304.03442 [F]: https://arxiv.org/abs/2304.03442
- MemTree, arXiv 2410.14052 [S]: https://arxiv.org/abs/2410.14052
- EM-LLM, arXiv 2407.09450 [S]: https://arxiv.org/abs/2407.09450
- MIRIX and ScreenshotVQA, arXiv 2507.07957 [F]: https://arxiv.org/abs/2507.07957 (87 hand-written questions over about 29k screenshots from 3 users; MIRIX 0.595 vs SigLIP RAG 0.441 vs long-context Gemini 0.117)
- FOCAL and DesktopBench, arXiv 2604.19541 [F]: https://arxiv.org/abs/2604.19541
- Shen, Li and Dietterich, task-switch detection, IJCAI 2007 [S]: https://web.engr.oregonstate.edu/~tgd/publications/ijcai07-TaskSwitches.pdf
- Event Segmentation Theory review (Kurby and Zacks 2008) [S]: https://pmc.ncbi.nlm.nih.gov/articles/PMC2263140
- Multiple event segmentation mechanisms (Nguyen et al., eLife 2025) [S]: https://elifesciences.org/articles/107955
- Lifelog Search Challenge 2022-24 review, arXiv 2506.06743 [S]: https://arxiv.org/abs/2506.06743
- Sleep-time compute, arXiv 2504.13171 [A]: https://arxiv.org/abs/2504.13171
- Anthropic, components of agent memory [F]: https://www.anthropic.com/engineering/components-of-agent-memory
- Hindsight, arXiv 2512.12818 [S]: https://arxiv.org/abs/2512.12818
- Ground Truth First, arXiv 2607.21962 [A]: https://arxiv.org/abs/2607.21962
- post-graph-rag (agent memory in PostgreSQL), arXiv 2612.14093 [A]: https://arxiv.org/abs/2612.14093
- Episodic memory benchmark (Huet et al.), arXiv 2501.13121 [S]: https://arxiv.org/abs/2501.13121
- Smart-To-Do, arXiv 2005.06282 [S]: https://arxiv.org/abs/2005.06282
- Meeting summary failure types (Cisco), arXiv 2604.21345 [S]: https://arxiv.org/abs/2604.21345
- Prior in-house research [P]: workelate/docs/research/agent-memory.md and agent-memory-notes/
