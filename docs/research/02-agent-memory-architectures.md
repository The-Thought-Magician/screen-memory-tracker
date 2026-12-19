# 02: Agent memory architectures and what independent tests say (as of 2026-12-19)

Angle: state-of-the-art LLM memory methods from 2024 to 2026, their independent benchmark results, and their cost in `claude -p` calls.
Prior work read first: `workelate/docs/research/agent-memory.md` and `agent-memory-notes/` (memory frameworks lose to long context there, but for exact bookkeeping, not fuzzy recall).

## Evidence tags

- [B] body read, but through a fetch that covered only the first ~100k characters; tables seen, appendices often not.
- [A] abstract or landing page only.
- [S] secondary source (blog, news, search snippet).
- [V] vendor or method author reporting on their own system.
- [K] my background knowledge, not re-checked this session.
- Tags stack: [B][V] means I read the body of a paper written by the vendor.

## 1. Bottom line

1. No memory method has a neutral, third-party score on a task like ours; every 90%+ number on LongMemEval or LoCoMo is self-reported with its own judge and answer model.
2. The only independent multi-system tests (MemoryAgentBench, the 2604.01707 reimplementation, GraphRAG-Bench, the Bricks Mem0-vs-long-context study) all say the same thing: plain RAG or long context matches or beats packaged memory layers, and graphs or hierarchy win only on multi-hop and summary questions.
No benchmark I read tests trend questions like "how has my focus changed".
3. Our biggest advantage is that the per-capture `claude -p` call already extracts entities, people, tasks and documents, so every "extract facts per item" write step can ride in that call at zero extra calls.
4. Our biggest gap is time: questions like "right after", "last week" and "this month" are temporal, and temporal reasoning is the weakest category for full context in every benchmark that splits it out.
5. The corpus outgrows long context: at roughly 150 captures a day the raw rows pass Sonnet 5.5's 1M-token window in about a month (section 4), and accuracy drops well before the window is full, so some retrieval or rollup layer is required.
6. Recommended: code-built episodes plus hybrid time-aware retrieval as the base, a day/week/month summary tree for trend questions, and a light entity index from the capture JSON for people and promises (section 5).

## 2. Ranked table

Ranked by fit for our case, not by benchmark score.
"Extra calls/day" assumes 150 captures a day and counts only calls beyond the existing one per capture.
"Query calls" counts `claude -p` calls per recall question, including the final answer.

| # | Method | What it stores | Write cost (extra calls/day) | Query calls | Independent scores | Vendor or self-reported scores | Fit |
|---|---|---|---|---|---|---|---|
| 1 | Code-built episodes ("Activity Frames", 2608.05784) [B][V] | Typed episodes (app, site, start, end, dwell, interruptions, pointers to raw rows), built by deterministic rules, no model | 0 | 1 (answer over a ~2k-token day block) | None | 98.4% vs raw rows 82.1% (Sonnet 4.5) / 91.1% (Opus 4.5) vs LLM summary 66.1% / 80.4% on 64 questions over 8 days of one user | High on cost and on the Claude result; same domain but different input (OS event rows every ~30 s with window titles, URLs and OCR, not model JSON every 2 min); n=64, one user, own SQL oracle, lenient grading (numbers within 30%, times within 45 min), single pass |
| 2 | LongMemEval memory-design recipe (2410.10813) [B] | Round-level values with fact-augmented keys, time-aware query expansion, Chain-of-Note reading over JSON | 0 if facts come from the capture call | 2 (time-range extraction, answer) | It is the benchmark authors' own ablation, the most neutral source here: fact keys +9.4% recall@k and +5.4% accuracy on average; time-aware expansion +6.8 to +11.3% recall on temporal questions, only with a strong model; Chain-of-Note worth up to ~10 points | n/a | High: cheap, proven, each piece maps to our data |
| 3 | Temporal summary tree (TiMem 2601.02845 [B][V], H-Mem 2605.15701 [B][V], RAPTOR [K]) | Leaves plus LLM summaries per session, day, week, month, profile | ~1/day + 1/week + 1/month (~1.3/day); TiMem's full tree costs +25-30% over its leaf layer | TiMem: 2 (planner, gate) + answer; H-Mem: decomposition + follow-ups + answer | 2604.01707 (shares authors with H-Mem, so not independent of it) found tree or hierarchical organisation beats flat storage; GraphRAG-Bench: RAPTOR best faithfulness on creative tasks but below plain RAG on fact recall | TiMem LongMemEval-S 76.9% (gpt-4o-mini), temporal ~68% (column order unconfirmed); H-Mem LongMemEval-S 89.2% judge accuracy (gpt-4o-mini) | High for "how has my focus changed this month"; summaries alone lose detail, so keep leaves |
| 4 | Hindsight (2512.12818) [B][V] | Facts, experiences, entity summaries, beliefs; entity, causal, temporal links | 0 extra if extraction folds into the capture call; observation and opinion updates add LLM calls (count not given) | Recall uses no LLM (vector + BM25 + graph spread + rule-based date parser, RRF, cross-encoder); 1 to answer | None | LongMemEval-S 83.6% (OSS-20B) vs 39% full context with the same weak model; 91.4% with Gemini-3 answering; temporal 79.7-91.0% | Medium-high as a pattern (four retrieval channels, rule-based dates); vendor paper (3 Vectorize.io authors), OSS-120B judge |
| 5 | Engram (2606.09900) [A] | Lossless episodes plus asynchronous bi-temporal facts with supersession | 0 on the hot path; async extraction (count not given) | 1 (retrieval has no LLM, as-of filter) | None | 83.6% vs full context 73.2% on LongMemEval-S at 9.6k vs 79k tokens, single author's own open harness with the official judge and published logs | Medium-high: "facts plus raw chunks" ablation matches our needs; abstract-level read only |
| 6 | Mastra Observational Memory [S][V] | Dated, prioritised bullet observations grouped by day; Reflector merges and drops stale items | ~1 per 30k new tokens (≈1-2/day for us) plus a rare reflection | 1 (observations sit in a stable prompt prefix) | None | LongMemEval-S 84.2% (gpt-4o), 94.9% (gpt-5-mini), gpt-4o judge, observer on gemini-2.5-flash | Medium: cheap and close to a daily journal, but Mastra's docs say Claude 4.5 models worked poorly as Observer/Reflector, and a running log will outgrow the window within months |
| 7 | HippoRAG 2 (2502.14802) [B] | Passages plus an OpenIE triple graph; Personalized PageRank over entities | 0 if triples come from the capture call (else 1-2 per item) | 2 (triple filter, answer) | GraphRAG-Bench (neutral, gpt-4o-mini): best or near-best on complex reasoning (53.4 vs 42.9 RAG) at ~1k prompt tokens; MemoryAgentBench: 41.6 overall, same as BM25 (41.5) | Avg QA F1 59.8 vs 57.0 NV-Embed-v2 | Medium: good for "what did I promise Y" chains, needs embeddings and graph code |
| 8 | Zep / Graphiti [B][V via prior notes] | Bi-temporal entity-edge graph (valid_at / invalid_at), episodes, communities | ~6 LLM stages per episode ≈ 900/day | Retrieval has no LLM; 1 to answer | MemoryAgentBench 24.0 (below BM25 41.5); 2604.01707 could not finish LongMemEval in two days; Zep's LoCoMo claim of 94.7 was measured at 75.1 by a rival | LongMemEval 71.2% vs 60.2% full context (gpt-4o) | Low: write cost is about 7 times today's capture calls; borrow its valid_at / invalid_at fields |
| 9 | Mem0 / Mem0g [B][V via prior notes] | Extracted facts in a vector store (+ graph in Mem0g) | 150/day (1 per add, April 2026 algorithm) | 1 | Bricks study: LoCoMo 57.7 vs 92.9 full context, LongMemEval 49.0 vs 82.4; MemoryAgentBench 21.1; 2604.01707: mid-pack; a blog test of OSS Mem0 got 32.4% on LongMemEval [S] | LoCoMo 92.5, LongMemEval 94.4 (hosted, own harness) | Low: doubles write calls and loses to long context in every neutral test |
| 10 | Generative Agents scoring (Park et al. 2023) [K] | Observations with an LLM importance score; periodic reflections | 0 if importance comes from the capture call; reflection a few times a day (unverified) | 0-1 (score = recency + importance + relevance, then answer) | None found on a recall benchmark (unverified); the paper judged believability with human raters | n/a | Medium as a ranking trick: recency decay and importance weight are free with our JSON |
| 11 | LightRAG / nano-GraphRAG / MS-GraphRAG [B] | Entity-relation graph plus community reports | 1+ per chunk to extract, plus community summaries | LightRAG 1 keyword + answer (~100k prompt tokens); GraphRAG global = map-reduce over hundreds of reports (~331k tokens) | GraphRAG-Bench: both below plain RAG on fact retrieval; MemoryAgentBench GraphRAG 23.4; HippoRAG 2 paper: LightRAG avg F1 6.6 | n/a | Low: costly queries, weak on facts; only global "themes" questions benefit |
| 12 | A-MEM (2502.12110) [K][A] | Zettelkasten notes with keywords, tags, links; old notes rewritten on write | Several per write (note, links, evolution; count unverified), so hundreds a day | 1 | 2604.01707: LoCoMo F1 26.7 (7B), LongMemEval 25.5, mid-to-low; TiMem's rerun 55.4% LongMemEval-S | n/a | Low: memory evolution rewrites history with no audit trail |
| 13 | MemoryOS / MemOS [B via 2604.01707] | Tiered short/mid/long pages with heat scores (MemoryOS); MemCubes with scheduler (MemOS) | Summaries and profile updates per page; MemOS has high token overhead | 1-2 | 2604.01707: MemOS led LoCoMo F1 (37.1 / 42.8); MemoryOS best accuracy per cost, 46.0 LongMemEval at 72B | MemOS vendor claims higher | Low-medium: ideas (heat, tiers) are usable; frameworks are not |
| 14 | Letta / MemGPT and agentic file memory [S][A] | Core blocks in prompt, archival vector store; or plain files the agent greps | Agent loop: several calls per write | Several (agent loop) | MemoryAgentBench MemGPT 28.3; 2606.04315 [A] found an agent managing flat text files had the best cross-scenario ranking; Letta's file agent 74.0% LoCoMo [V] | n/a | Medium for queries only: an agent with SQL tools over our tables is the same idea, but costs 3-8 calls per question |
| 15 | MemoRAG (2409.05591) [A] | Trained KV-compressed global memory model | Needs a self-hosted trained model | 2+ | None found | Own paper only | Not usable: needs open weights |
| 16 | EM-LLM (2407.09450) [B] | Surprise-segmented events in the KV cache | Needs token log-probs and attention keys | n/a | Own paper only | Beats InfLLM and RAG on LongBench | Not usable with `claude -p`; borrow the idea (event boundaries + temporal-neighbour retrieval) |

## 3. What the independent evaluations actually say

### MemoryAgentBench (ICLR 2026, 2507.05257) [B via prior notes]
Long context (Claude 3.7 Sonnet 49.6, GPT-4o 48.8) beat every RAG and memory agent overall.
BM25 (41.5) tied HippoRAG 2 (41.6) and beat GraphRAG (23.4), Zep (24.0), MemGPT (28.3) and Mem0 (21.1).
RAG wins only on accurate retrieval; long context wins on long-range understanding, which is our "how has my focus changed" question.

### GraphRAG-Bench (ICLR 2026, 2506.05690) [B]
Neutral harness, gpt-4o-mini, novels and medical text.
On fact retrieval plain RAG with a reranker scored 60.9, HippoRAG 2 60.1, LightRAG 58.6, MS-GraphRAG 49.3, RAPTOR 49.3.
On complex reasoning HippoRAG 2 scored 53.4, MS-GraphRAG 50.9, plain RAG 42.9.
On contextual summary MS-GraphRAG 64.4 and HippoRAG 2 64.1 beat RAG 51.3.
Prompt size per query: RAG ~0.9k, HippoRAG 2 ~1k, RAPTOR ~3.4k, LightRAG ~101k, MS-GraphRAG global ~331k tokens.
Reading for us: graphs help multi-hop and summary questions, hurt simple lookups, and only HippoRAG 2 does so cheaply.

### Unified reimplementation of ten methods (2604.01707) [B]
Qwen2.5 7B/72B backbones, F1 scoring, same embedder for all.
MemOS led LoCoMo; MemTree and MemoryOS led LongMemEval; Zep did not finish LongMemEval in two days.
Findings: hierarchy beats flat storage, keeping raw text beats triples alone (Mem0 often beat Mem0g), knowledge updates degrade as memory grows, tool-call-managed memory is fragile.
Caveat: authors include Fang, Liu and Ma (CUHK-Shenzhen, Huawei Cloud), who also wrote H-Mem, so their "hierarchy wins" finding and H-Mem's scores are not independent of each other.

### Bricks Mem0-vs-long-context study (2603.04814) [B via prior notes]
GPT-5-mini full context 92.9 on LoCoMo and 82.4 on LongMemEval vs Mem0 57.7 and 49.0.
One memory system, same-family judge, static ingestion.

### LongMemEval's own design ablations (2410.10813) [B]
Storing summaries or facts instead of raw rounds lowered QA, except on multi-session questions, where facts helped.
Using facts as extra index keys (not replacing values) raised recall@5 from 0.582 to 0.644 and GPT-4o accuracy from 0.615 to 0.657.
Time-aware query expansion lifted temporal recall@5 from 0.489 to 0.526, but a weak model (Llama 3.1 8B) made it worse (0.384).
GPT-4o kept improving past 20k retrieved tokens; small readers fell off after ~3k.

### BEAM (ICLR 2026, 2510.27246) [B]
At 100k to 10M tokens, long context scored 0.10-0.28, RAG 0.21-0.33, LIGHT 0.19-0.36 (small and mid models only).
LIGHT's biggest gain was summarisation (e.g. 0.33 vs 0.11 long context at 500k), from its scratchpad of salient facts.
Temporal reasoning stayed near 0.0-0.2 for every method, so no architecture has solved it.
LIGHT costs 2 LLM calls per write and one filter call per scratchpad chunk per query.

### Screen-history benchmarks (the closest to our data)
ScreenMemEval (in StreamEmbed, 2611.18516) [B]: 10,426 questions over 184 hours of screen history from two humans and one agent, capture every 5 s.
It measures retrieval only: a fine-tuned screenshot embedding index reached recall@10 83.4 vs 78.6 for OCR text plus BM25 on the main human history.
Pixels beat OCR text because layout and selection state are lost in text.
Activity Frames (2608.05784) [B]: Sonnet 4.5 answering from a code-built ~2k-token day block scored 98.4% vs 82.1% from raw rows and 66.1% from a Sonnet-written summary.
Its questions are mostly time and count questions (dominant app, minutes, ordering, "did I visit"), which favour structured episodes; it does not test "what was the meeting about".
Its author also found the LLM summary changed text on every regeneration, while the compiled block was byte-identical.

### Benchmarks with no clear winner
Beyond Recall (AAAI-27, 2612.18117) [A]: systems found the full evidence 70.0% of the time but answered correctly only 40.7%, and no method won every task.
DC-Bench (2612.01503) [A]: best existing memory kept decision-critical information 57.5% of the time and used it correctly 27.9%.
Cross-scenario study (2606.04315) [A]: an agent that manages flat text files through tools ranked best across five scenarios; specialised memory systems did not generalise.

### Vendor numbers to discount
Mem0 94.4, Mastra 94.87, Hindsight 91.4, H-Mem 89.2, ByteRover 92.8 and EverMemOS 82 on LongMemEval-S each use a different answer model, judge and sometimes subset [S][V].
A LoCoMo audit found 6.4% of the answer key wrong and a judge that accepts many wrong-but-topical answers, so LoCoMo scores above ~90 are noise [S, from prior notes].

## 4. Corpus-size arithmetic (decides long context vs retrieval)

Assumptions: one capture row is 200-400 tokens of JSON; one code-built episode row is ~150 tokens; ~25-40 episodes a day; a daily summary is ~1.5k tokens.

| Span | Raw capture rows (150/day) | Episode rows | Daily summaries |
|---|---|---|---|
| 1 day | 30k-60k | 4k-6k | 1.5k |
| 1 week | 210k-420k | 30k-40k | 10k |
| 1 month | 0.9M-1.8M | 120k-180k | 45k |
| 1 year | 11M-22M | 1.5M-2.2M | 550k |

For reference, LongMemEval-S is ~115k tokens, and Sonnet 5.5's window is 1M tokens (platform docs); I have not checked whether `claude -p` on a subscription gets the full 1M.
Raw rows: a week fits in one call; a month does not.
Episode rows: about six months fit; a year does not.
Daily summaries: a year fits in under 600k tokens.
Fitting is not the same as answering well: LongMemEval and BEAM both show accuracy falling as noisy context grows, and the subscription quota is weighted by tokens, so a 400k-token read costs far more than a 5k-token retrieval read.
So "how has my focus on Z changed this month" can be answered by long context over episodes or day summaries (45k-180k tokens), while "what was the design spec meeting about" should use retrieval down to the capture rows (~5-20k tokens).

## 5. Recommended architectures

### A. Base layer: code-built episodes plus hybrid, time-aware retrieval (recommended first)
- Write: the existing capture call adds a few fields at zero extra calls: normalised project or topic, entity list with roles, a one-line verbatim-ish evidence quote, an importance score (Generative Agents), and a "new activity" flag.
- Code (no model) then folds consecutive captures into episodes by app, document or URL, project and idle gaps, like Activity Frames and EM-LLM's event boundaries.
- Duration questions need heartbeat rows: the agent should write a no-model row every 2 minutes even when the screen did not change or the user is idle, so code can compute dwell time; change-triggered captures alone cannot answer "how long on Z".
- Segment per monitor or record which monitor has focus: Activity Frames saw per-app totals diverge 26% from its oracle on a multi-monitor day, and the owner has two monitors.
- Store episodes and captures in Postgres with tsvector full-text, date columns and entity arrays; add vectors only if an embedding source is approved.
- Query: one call turns the question into a time range, entities and keywords (LongMemEval's time-aware expansion); code runs full-text plus filters, pulls neighbouring episodes for "right after" and "before", and ranks by relevance, recency and importance.
- Answer: one call reads the candidates as JSON with Chain-of-Note style notes and cites episode IDs, which code checks.
- Cost: 0 extra write calls; 2 calls per question, ~5-20k tokens each.
- Why: every piece has neutral or benchmark-author evidence, it fits the quota, and it handles "when did I last" and "what did I do right after".

### B. Rollup layer: day, week and month summary tree (add for trend questions)
- One call each night writes a day summary from that day's episodes (projects, time per project, meetings, promises, open items); one call a week and one a month roll those up (TiMem, H-Mem, RAPTOR).
- Keep the leaves: LongMemEval and 2604.01707 both show summaries alone lose detail.
- Query: trend and "this month" questions read the relevant day and week summaries in long context (45k tokens a month); detail questions drill down into episodes.
- Cost: ~1.3 extra calls a day; 1-2 calls per question, ~10-180k tokens depending on span.
- Why: it is the only family that consistently wins on summarisation and long-range questions (BEAM's LIGHT, GraphRAG-Bench summary tasks, MemoryAgentBench long-range understanding).
- Risk: summaries drift between regenerations (Activity Frames saw this), so generate each once, store it, and never rewrite history.

### C. Entity and commitment index (add for people and promises)
- From the capture JSON, code upserts people, projects and documents into an entity table and links each to episodes; action items become commitment rows with person, due hint, source episode and status.
- This is HippoRAG's entity graph and Graphiti's valid_at / invalid_at fields without their per-item LLM stages.
- Query: "what did I promise Y last week" becomes an entity plus time lookup, then one answer call.
- Cost: 0 extra write calls; 2 per question.
- Skip Graphiti, Mem0 and LightRAG as libraries: their write cost (150 to ~900 extra calls a day) or query cost (~100k-331k tokens) does not fit a subscription quota, and they lose to simple baselines in neutral tests.

### Optional: agentic query mode
For hard questions, give `claude -p` read-only SQL tools over these tables and let it search in a loop.
The cross-scenario study and Letta's file experiment suggest this generalises best, but it costs 3-8 calls per question, so use it as a "dig deeper" button, not the default.

## 6. Open questions

1. Embeddings: `claude -p` does not provide them, and the fixed decisions name no embedding provider; dense and hybrid methods (HippoRAG 2, Hindsight, Engram) need one, so decide between full-text only, a small local embedder on the laptop, or a hosted embedding API.
2. Where queries run: `claude -p` runs on the laptop, not on Vercel, so dashboard recall either proxies to the laptop (no answers when it is off) or needs another model route; this also sets the per-question quota cost.
3. Detail lost after 30 days: screenshots are deleted, and ScreenMemEval shows text loses layout and selection detail versus pixels; the capture JSON should keep a richer near-verbatim text field (key on-screen text, meeting title, document headings), because it becomes the only lasting record.
4. Claude as summariser: Mastra's docs say Claude 4.5 models did poorly as Observer and Reflector, and Activity Frames found Sonnet summaries less accurate than structured rows; test Sonnet 5.5 on our own rollups before trusting them.
5. Temporal reasoning: no method solves it on BEAM or MemoryAgentBench; compute dates, durations and orderings in SQL and give the model resolved dates.
6. Our own test set: no benchmark matches screen-summary recall; write 50-100 questions from the first month of real data in the four owner shapes (meeting content, last time, promises, trends) and score A, A+B and A+B+C against "long context over the matching week".
7. Abstract-only claims (Engram, DC-Bench, Beyond Recall, cross-scenario study, MemoRAG) should be read in full before they drive a decision.
8. Entity identity: folding extraction into the capture call does not tell "Raj" and "Rajesh K." apart; passing a short list of known people and projects into the capture prompt keeps it at zero extra calls, but needs testing.
9. Supersession: if a promise is later done or cancelled, the commitment row needs a status change by rule or by the next capture call; no benchmark shows LLM-decided invalidation working well (prior notes: STALE, MEME).

## Sources

- LongMemEval https://arxiv.org/abs/2410.10813
- MemoryAgentBench https://arxiv.org/abs/2507.05257
- GraphRAG-Bench https://arxiv.org/abs/2506.05690
- Unified reimplementation of ten methods https://arxiv.org/abs/2604.01707
- Mem0 vs long context (Bricks) https://arxiv.org/abs/2603.04814
- BEAM / LIGHT https://arxiv.org/abs/2510.27246
- HippoRAG 2 https://arxiv.org/abs/2502.14802
- EM-LLM https://arxiv.org/abs/2407.09450
- MemoRAG https://arxiv.org/abs/2409.05591
- TiMem https://arxiv.org/abs/2601.02845
- H-Mem https://arxiv.org/abs/2605.15701
- MemForest https://arxiv.org/abs/2605.23986
- Hindsight https://arxiv.org/abs/2512.12818
- Engram https://arxiv.org/abs/2606.09900
- Mastra Observational Memory https://mastra.ai/research/observational-memory
- Activity Frames https://arxiv.org/abs/2608.05784
- StreamEmbed / ScreenMemEval https://arxiv.org/abs/2611.18516
- Beyond Recall https://arxiv.org/abs/2612.18117
- DC-Bench https://arxiv.org/abs/2612.01503
- Cross-scenario generality / AutoMEM https://arxiv.org/abs/2606.04315
- Letta file-system benchmark https://www.letta.com/blog/benchmarking-ai-agent-memory
- Zep paper https://arxiv.org/abs/2501.13956
- Mem0 paper https://arxiv.org/abs/2504.19413
- A-MEM https://arxiv.org/abs/2502.12110
- Generative Agents https://arxiv.org/abs/2304.03442
- RAPTOR https://arxiv.org/abs/2401.18059
- Mem0 OSS blog test https://dev.to/everest_an/-i-benchmarked-ai-agent-memory-in-2026-and-the-numbers-tell-a-different-story-than-the-marketing-2ae4
- Claude Sonnet 5.5 overview (context window) https://platform.claude.com/docs/en/models/sonnet-5-5/overview
- Prior in-house notes: workelate/docs/research/agent-memory-notes/
