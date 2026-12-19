# 03: Retrieval stack for Memory search

Researched 2026-12-19 (UTC).
Scope: hybrid search, embeddings, reranking and query understanding that run on Neon Postgres (Vercel Marketplace, Free plan) and Vercel Functions (Node, Fluid Compute).

Evidence labels used below:
- **[read]** means I fetched the primary page with a web-fetch tool and read its summary of the relevant section, not every line of the page.
- **[abstract]** means I read only the abstract.
- **[secondary]** means a search summary, a third-party page or a vendor claim I did not check against the original.

## 1. Recommendation in one screen

1. Keep everything in one Neon Postgres database: captures, episodes, facts, vectors and text indexes.
2. Lexical side: try Neon's `lakebase_text` BM25 index first; if the project can't enable Lakebase Search, use built-in `tsvector` + GIN + `ts_rank_cd`, plus `pg_trgm` for names and typos.
3. Vector side: `pgvector` 0.8.7 (what Neon ships), `halfvec(1024)` columns, exact scan inside a time filter, with an HNSW index only once rows pass about 100k.
4. Embeddings: hosted Voyage `voyage-4` for documents and queries, called from the laptop agent at ingest and from Vercel at query time.
5. Fusion: reciprocal rank fusion (RRF, k = 60) in one SQL statement, 40–50 candidates per side.
6. Reranking: Voyage `rerank-3-lite` (or `rerank-3`) on the top 50 fused rows, keeping 15.
7. Contextual retrieval for free: the existing `claude -p` capture call also writes a self-contained `retrieval_text` (date, weekday, IST time, app, project, episode), and the agent rolls consecutive captures into episode rows.
8. Facts table: promises, action items and decisions extracted at capture time become rows with `person`, `kind` and `ts`, so "what did I promise Y" is a filter, not a similarity guess.
9. Query time: an agentic tool loop on Vercel, where Claude gets today's date and the IST zone and calls `search`, `timeline`, `neighbors` and `facts` tools until it can answer with cited rows.
10. Answer model (owner decides, section 5): my recommendation is option C, the laptop relay when the laptop is awake and a metered Claude Haiku 5.5 call from Vercel otherwise, with Sonnet 5.5 as an opt-in "think harder" button.
11. No screenshot/image embeddings in v1.

Expected running cost at 10 questions a day: about $2–4/month with Haiku 5.5, about $20–60/month with Sonnet 5.5, and $0 for Neon, Voyage embeddings and reranking while inside free tiers and called with our own Voyage key (details in sections 5 and 6).

## 2. What Neon actually supports today

### 2.1 Extensions

- Neon lists `vector` (pgvector) at **0.8.7** for Postgres 14–19 [read: neon.com/docs/extensions/pg-extensions].
- pgvector upstream is at 1.0.0, where iterative HNSW scans are on by default; on Neon's 0.8.7 you must `SET hnsw.iterative_scan = relaxed_order` yourself for filtered queries [read: github.com/pgvector/pgvector].
- `halfvec` supports HNSW up to 4,000 dimensions, `vector` up to 2,000, and binary quantization works through an expression index on `binary_quantize(...)` [read: pgvector README].
- `pg_search` (ParadeDB) is marked **Unavailable**; Neon stopped it for new projects on 2026-03-19 and points users to Lakebase Search [read: pg-extensions page; secondary: Neon changelog and migration guide].
- `pg_textsearch` (Timescale BM25) and `pgvectorscale` are not in Neon's extension list [read].
- `rum` is available only up to Postgres 17 [read].
- `pg_trgm` 1.6 and `btree_gin` are available on all versions [read].

### 2.2 Lakebase Search (Neon is now part of Databricks Lakebase)

- `lakebase_text` adds a `lakebase_bm25` index over a normal `tsvector` column, with true corpus-wide BM25 scoring (`k1`, `b` tunable) and top-K pushdown via Block-Max WAND [read: neon.com/docs/extensions/lakebase-text, neon.com/docs/ai/lakebase-search].
- It needs Postgres 16 or later and has no dependency on pgvector [read].
- The query operator is `tsv <@> to_bm25query(to_tsvector('english', $q), 'index_name')`, which returns a negative score; you must filter `score < 0` [read: neon.com/guides/lakebase-vector-bm25-search].
- `lakebase_vector` adds a `lakebase_ann` index (IVF + RaBitQ) that is a superset of pgvector, with the index stored outside compute memory so it survives scale-to-zero [read: lakebase-search overview; secondary: lakebase-vector reference].
- Neon publishes a full hybrid RRF query (k = 60, 40 candidates per side, optional 0.8/1.0 weights) [read: neon.com/guides/hybrid-search-postgres-bm25-vector-rrf; the fetch tool paraphrased the SQL rather than quoting it, so copy it from the page itself].
- **Open:** no page I read says Lakebase Search is on the Free plan, and the `lakebase_vector` reference says it must first be "enabled on your Neon project"; a June 2026 changelog called it private preview while the July 2026 blog says "available to everyone" [secondary for the changelog, read for the blog].
- At our size (about 50k rows a year) IVF and RaBitQ buy nothing; the only real gain from Lakebase is proper BM25 ranking on the lexical side.

### 2.3 Free plan limits that shape the design

- Storage: 1 GB per project, 20 GB per account [read: neon.com/pricing, neon.com/docs/introduction/plans].
- Compute: 100 CU-hours per project per month, autoscaling up to 2 CU, scale-to-zero after 5 minutes that can't be turned off [read].
- Egress: 5 GB per project per month [read].
- Launch plan if we outgrow it: $0.106 per CU-hour and $0.35 per GB-month, no minimum [read].

## 3. Storage budget (this decides vector size more than any benchmark)

Assumptions: 50k capture rows a year, summary JSON about 1.5 KB, OCR-like text capped at 2 KB, Postgres TOAST compression roughly halving long text.

| Item per capture row | Size |
| --- | --- |
| Summary JSON + `retrieval_text` | ~1.5 KB |
| OCR text, capped at 2 KB | ~1–2 KB |
| Stored `tsvector` | ~1–1.5 KB |
| GIN or BM25 index share | ~1 KB |
| `halfvec(1024)` | 2 KB |
| HNSW index share (if built) | ~2–3 KB |
| btree indexes, tuple overhead | ~0.5 KB |
| **Total** | **~7–11 KB** |

- Captures alone: 50k × 7–11 KB ≈ **350–550 MB in year one**.
- Episodes (about 5–8k a year) and facts (a few thousand) add roughly 50–80 MB.
- Vector choices per year of captures: `vector(1024)` float32 ≈ 200 MB, `halfvec(1024)` ≈ 100 MB, `halfvec(512)` ≈ 50 MB, binary 1024-bit ≈ 6 MB.
- Year one fits in 1 GB with `halfvec(1024)` and no HNSW index; year two does not without one of these steps:
  - drop OCR text older than 90 days (keep the summary),
  - or switch captures to `halfvec(512)` (Voyage `output_dimension: 512`),
  - or move to the Launch plan (about $0.35–0.70 a month for the extra storage).
- Do not store full untruncated OCR text in Neon; it is the largest and least useful column.

## 4. The stack in detail

### 4.1 Data model

- `captures(id, ts timestamptz, ended_at, monitor, app, window_title, urls text[], people text[], project, summary jsonb, ocr_text text, retrieval_text text, tsv tsvector, emb halfvec(1024), episode_id)`.
- `episodes(id, started_at, ended_at, title, summary, apps text[], people text[], projects text[], tsv, emb halfvec(1024))`: consecutive captures with the same task merged into 10–90 minute blocks.
- `facts(id, capture_id, episode_id, ts, kind, person, text, due_at, status, tsv, emb halfvec(1024))`: `kind` is one of `promise`, `action_item`, `decision`, `question`.
- Indexes: btree on `ts` / `started_at`; GIN on `people`, `apps`, `projects`; GIN (or `lakebase_bm25`) on `tsv`; `pg_trgm` GIN (`gin_trgm_ops`) on `window_title` and on the expression `array_to_string(people, ' ')`, because trigram ops don't index `text[]` directly.
- LongMemEval's "fact-augmented key expansion", which appends extracted facts to each item's retrieval key, raised recall@k by 9.4% and final accuracy by 5.4% on average [read: arxiv.org/html/2410.10813v2, Table 3].
- To get that effect, the extracted facts are also written into the `retrieval_text` of their capture and episode, not only into the `facts` table.
- On granularity the paper is mixed: whole sessions gave higher retrieval recall, while single rounds gave better answers with GPT-4o; that is the argument for indexing both captures (fine) and episodes (coarse).

### 4.2 Contextual retrieval, adapted

- Anthropic's method prepends a short LLM-written context to each chunk before embedding and BM25 indexing [read: anthropic.com/engineering/contextual-retrieval].
- Measured top-20 retrieval failure (1 − recall@20) on their corpora: baseline 5.7%, contextual embeddings 3.7% (−35%), plus contextual BM25 2.9% (−49%), plus Cohere reranking of top 150 down to 20 1.9% (−67%) [read].
- Those numbers come from chunked long documents (code, papers, fiction), not from short LLM-written activity summaries, so our gain will be smaller: our rows are already self-contained, and what they lack is mostly *time and episode* context.
- Our version costs nothing extra: the capture prompt for `claude -p` adds one field, `retrieval_text`, a 2–3 sentence self-contained description that names the weekday, date, IST time, app, project and what came before.
- When an episode closes, the agent writes the episode title into the header of its member captures before embedding, so "the design spec meeting" also matches the captures inside it.
- Both `tsv` and `emb` are built from `retrieval_text` (+ capped OCR text for `tsv` only), which gives contextual embeddings and contextual BM25 in one step.

### 4.3 Embeddings

- Recommended: Voyage `voyage-4` at 1024 dims, `output_dtype: float`, stored as `halfvec(1024)`.
- Prices: `voyage-4-large` $0.12/M, `voyage-4` $0.06/M, `voyage-4-lite` $0.02/M tokens, and the first 200M tokens per account are free [read: docs.voyageai.com/docs/pricing].
- The page does not say whether the free tokens reset monthly; assume one-time; the Batch API gives 33% off but free tokens don't apply to it [read].
- Our volume: 50k captures × ~350 tokens + episodes + facts ≈ 20–25M tokens a year, so the free 200M lasts about 8 years, and after that it is under $2 a year.
- The voyage-4 family (large, base, lite, nano) shares one embedding space, so documents and queries may use different members [secondary: MongoDB announcement, Voyage blog].
- `voyage-4-nano` is open weights (Apache 2.0, ~340M params, 32k context, 256–2048 dims), but its model card lists only Sentence Transformers, Transformers and GGUF builds, no ONNX/transformers.js [read: huggingface.co/voyageai/voyage-4-nano].
- `output_dimension` accepts 256/512/1024/2048 and `output_dtype` accepts int8 and binary, trained with quantization awareness; Voyage gives no quality numbers for the reduced forms [secondary: Voyage docs via search].
- Voyage models are callable from Vercel through AI Gateway (`voyage/voyage-4`, `voyage/rerank-3`) with the AI SDK `embed` and `rerank` helpers [read: vercel.com/changelog, Sept 30 2026].
- AI Gateway bills at list price, so Voyage's account-level free tokens likely don't apply there; call the Voyage API directly with our own key (or bring that key to AI Gateway) to use the free 200M.
- Language: `to_tsvector('english', ...)` stems English only; if the owner's screens include other languages, use the `simple` config for a second `tsv` or `lakebase_tokenizer`, and check voyage-4's multilingual quality (not verified here).
- Why hosted, not local: the query embedding must be computed on Vercel, or search breaks whenever the laptop is off; a local-only model on the laptop can't serve that.
- Local alternative, if the owner wants no text sent to Voyage: EmbeddingGemma-300m (`onnx-community/embeddinggemma-300m-ONNX`, q8 or q4, 768 dims with Matryoshka 512/256/128, 2K context, "under 200 MB of RAM when quantized") with `@huggingface/transformers` v4 on the laptop [read: huggingface.co/blog/embeddinggemma].
  - Cost of that path: the same ONNX model must also run inside the Vercel function for queries, adding a ~200–300 MB download and model load on each cold start (estimate, not measured).
  - EmbeddingGemma ranks first under 500M params on MTEB multilingual, English and code [secondary: search summary of arXiv 2509.20354]; its license was not stated on the page I read (likely Gemma terms, unverified).
  - Neon AI Gateway also hosts `qwen3-embedding-0-6b` (1024 dims, $0.02/M) [read: neon.com/docs/ai-gateway], but one Neon page says AI Gateway works on Free and another says it needs Launch/Scale, so don't depend on it yet [read vs secondary].
- Note: embedding text goes to Voyage (owned by MongoDB); the same text already goes to Anthropic and Neon.

### 4.4 Hybrid query and fusion

- One SQL statement per search call, shaped like Neon's guide: vector top 50 by `emb <=> $qvec`, lexical top 50 by BM25 (or `ts_rank_cd`), both inside the same `ts BETWEEN $from AND $to` and optional `people && $people` / `app = $app` filters, merged by `1/(60 + rank_v) + 1/(60 + rank_k)`.
- Add a third, optional list from `pg_trgm` similarity on `people` and `window_title` for misspelled names.
- With a time filter, Postgres can use the btree on `ts` and do an exact vector scan on the few thousand rows left; that is both faster and exact compared with HNSW post-filtering on 0.8.7.
- Build HNSW (`halfvec_cosine_ops`, `m = 16`, `ef_construction = 64`) only when unfiltered queries over >100k rows get slow, and then set `hnsw.iterative_scan = relaxed_order`.
- If `lakebase_bm25` is used, set `lakebase_bm25.prefilter = on` (default off, `default_limit` 1000) for time-filtered queries, or a narrow window like "last Tuesday" can post-filter the BM25 top-K down to almost nothing.
- RRF needs no tuning; Elastic found a tuned linear mix slightly better on average but with weights that varied by dataset [secondary: elastic.co blog].

### 4.5 Reranking

- Voyage `rerank-3` ($0.05/M) and `rerank-3-lite` ($0.02/M), released 2026-09-30, 32k context, instruction-following, 200M free tokens [read: Voyage pricing; read: Vercel changelog; secondary for the benchmark claims].
- Vendor claims: rerank-3 beats Cohere Rerank v4.0 Pro by about 2.1–2.7% nDCG@10 and Qwen3-Reranker-8B by 3.3% [secondary, numbers differ between listings].
- Per question: 50 candidates × ~300 tokens ≈ 16k tokens, about $0.0003 on lite and $0.0008 on rerank-3, so free for years at our volume.
- The instruction field is useful here: "Prefer rows where the user made a commitment to the named person" changes ranking without code.
- Local alternative: a small cross-encoder in transformers.js on Vercel, with the same cold-start cost as local embeddings; not worth it at this price.

### 4.6 Query understanding and the agent loop

The three example questions are not similarity problems:
- "What was the design spec meeting about and what did I do right after?" is *find an anchor, then read the timeline after it*.
- "When did I last work on X?" is *match X, sort by time descending, take the first*.
- "What did I promise Y last week?" is *filter facts by person, kind and time range*.

So the answer step is a small tool loop on Vercel (AI SDK `generateText` with tools, `stopWhen` after ~6 steps):
- `search(query, from?, to?, apps?, people?, level = capture|episode|fact, limit)` runs the hybrid SQL + rerank and returns ids, times, titles and short summaries.
- `timeline(from, to, level)` returns episodes in order, for "what did I do on Tuesday".
- `neighbors(id, direction = before|after, minutes | n)` returns the rows just before or after an anchor, for "right after".
- `facts(person?, kind?, from?, to?, query?)` is the self-query filter for promises and action items.
- `get(id)` returns one row in full, including OCR text if it is still kept.
- The system prompt gives the current time in IST and UTC, the user's working hours and the list of known projects and people, so Claude resolves "last Tuesday" and "last week" itself and passes explicit UTC bounds.
- Why the model and not `chrono-node`: LongMemEval found time-aware query expansion raised temporal-question recall by 6.8–11.3% on average with GPT-4o as the time-range extractor, but a weak extractor (Llama 3.1 8B) made recall *worse* than no expansion (0.384 vs 0.421) [read: arxiv 2410.10813v2, Table 4].
- `chrono-node` (2.x) stays as a cheap pre-parse to pre-fill the date filter chips in the UI, not as the source of truth.
- Agentic loops help most on multi-step questions: a keyword-only agent reached "over 90%" of a vector RAG system's metrics with no vector database [abstract: arXiv 2602.23368], and other 2026 studies are mixed on cost versus gain [abstract: arXiv 2601.07711; secondary: others].
- The reading step should cite rows (time + title) and say "not found in memory" when nothing matches; LongMemEval found reading format alone moved QA accuracy by up to 10 points [read: abstract and §5.5].

## 5. Query-time answer: where Claude runs

| Option | What happens | Money cost | What can go wrong |
| --- | --- | --- | --- |
| A. Metered API from Vercel | Vercel runs the tool loop with an Anthropic key or Vercel AI Gateway | Haiku 5.5 ≈ $0.006/question; Sonnet 5.5 ≈ $0.05–0.11/question | A monthly bill; set a spend cap |
| B. Relay to laptop | Vercel puts the question on an Upstash Redis list; the agent pops it, runs `claude -p` with the same tools (as an MCP server or a CLI that calls the Vercel search API), pushes the answer back; the page waits on a stream | $0 marginal; uses subscription quota | Works only while the laptop is on and awake; adds `claude -p` start-up seconds; competes with capture calls for quota; check Anthropic's consumer terms for automated use |
| C. Hybrid | Use B when the agent heartbeat is under 2 minutes old, else A | Mostly $0, A as fallback | Two code paths to keep in sync |

- Retrieval itself (Neon + Voyage + rerank) runs on Vercel in every option, so search results always work; only the written answer depends on the choice.
- Prices: Sonnet 5.5 $2 / $10 per M input/output, cache reads at 5% of input; Haiku 5.5 $0.10 / $0.50 for prompts up to 100k tokens, with cache reads at $0.01/M [read: platform.claude.com Haiku 5.5 overview and pricing pages].
- Both use the newer tokenizer, so the same text is about 30% more tokens than on Haiku 4.5 [read].
- Token estimate per question: 3–4 tool turns, a ~3k-token cached system prompt plus tools, 4–8k tokens of tool results per turn, so about 30–50k input and 2–3k visible output.
- Adaptive thinking is on by default (Haiku 5.5 default effort `medium`, Sonnet 5.5 `high`), and thinking tokens bill as output; I assume 2–8k thinking tokens per question at `effort: low`/`medium`, which the loop should pin.
  - Haiku 5.5: 40k × $0.10/M + 5–11k × $0.50/M ≈ **$0.006–0.010** per question.
  - Sonnet 5.5: 40k × $2/M + 5–11k × $10/M ≈ **$0.13–0.19**, or about $0.07–0.13 with prompt caching of the growing prefix.
- Per month: 5 questions/day ≈ $1–1.5 (Haiku) or $10–30 (Sonnet); 10/day ≈ $2–3 (Haiku) or $20–60 (Sonnet); 20/day ≈ $4–6 (Haiku) or $40–115 (Sonnet).
- At Sonnet's default `high` effort the thinking share could be larger still; measure on the first 20 real questions.
- Vercel AI Gateway gives $5 of free credit a month with zero markup on a subset of models, and the free credit stops once you buy credits [secondary: vercel.com/docs/ai-gateway/pricing via search]; if Haiku 5.5 is in that subset, option A with Haiku is free at our volume (unverified).
- Neon AI Gateway also lists Claude Haiku 5.5 and Sonnet 5.5 at list price on prepaid credits ($5 minimum) [read], but its plan requirement is in conflict (see 4.3).

## 6. Monthly cost and laptop load

| Component | Cost at our volume | Notes |
| --- | --- | --- |
| Neon Free | $0 | 1 GB lasts about one year (section 3); compute see below |
| Voyage embeddings | $0 (direct key) / ~$0.12 via AI Gateway | ~2M tokens/month vs 200M free |
| Voyage rerank | $0 (direct key) / ~$0.10 via AI Gateway | ~5M tokens/month at 10 questions/day vs 200M free |
| Answer model | ~$2–3 (Haiku) / ~$20–60 (Sonnet) at 10/day | $0 if relay or free Gateway credit covers it |
| Ingest `claude -p` | $0 | subscription, already decided |

- **Neon compute risk:** a write every 2 minutes keeps the compute awake through the working day; at the minimum 0.25 CU (assumed, check the project's autoscaling floor) that is ~0.25 × 11 h × 30 ≈ 80 CU-hours, close to the 100 CU-hour cap.
- Fix: the agent queues rows locally and flushes every 20–30 minutes, so the compute wakes ~25 times a day for ~6 minutes each, about 0.6 CU-hours a day or ~20 CU-hours a month.
- Laptop load with the recommended stack: one extra HTTPS call to Voyage per flush; no model in RAM, no GPU.
- Laptop load with the local EmbeddingGemma option: ~200 MB RAM while loaded and a few hundred ms of CPU per batch (estimate); unload the model between flushes.

## 7. Expected quality gain over FTS + "Claude reads 20 rows"

No published benchmark covers screen-activity logs, so these are borrowed numbers and must be confirmed on the owner's own data.

- Adding lexical to dense vectors: in Anthropic's test, adding BM25 to contextual embeddings cut top-20 failures from 3.7% to 2.9% [read].
- Adding a semantic model to BM25: Elastic fused BM25 with ELSER (a learned sparse model, not dense vectors) by RRF and got +18% nDCG@10 over BM25 alone on BEIR subsets, never worse on any set, but only +1.4% over ELSER alone, so most of that gain came from the semantic model [secondary: Elastic].
- Reranking: failures 2.9% → 1.9% in Anthropic's test [read].
- Contextual chunk text: failures 5.7% → 3.7% for embeddings [read], expected smaller here because our rows are already self-contained summaries.
- Facts appended to retrieval keys: +9.4% recall@k, +5.4% QA accuracy on LongMemEval [read]; the separate `facts` filter table has no published number.
- Time-range extraction by a strong model: +6.8–11.3% recall on temporal questions [read].
- The biggest gain for the owner's example questions is likely the tool loop (`neighbors`, `facts`, sorted "last time"), which the baseline cannot do at all; I found no number for this specific case.

How to measure it:
- Write 40 questions from real history across four types: topic recall, "when did I last", "right after/before", promises to a person.
- Record the correct row ids for each.
- Compare recall@10 and answer correctness for (a) FTS + 20 rows, (b) hybrid + RRF, (c) + rerank, (d) + tool loop.
- Keep each layer only if it moves the numbers.

## 8. Alternatives considered

- **ParadeDB `pg_search` on Neon:** no longer available for new projects.
- **`pg_textsearch` / pgvectorscale:** not offered on Neon.
- **Lakebase `lakebase_ann` instead of pgvector HNSW:** built for 100M+ vectors; no gain at 50k rows; use only if Lakebase Search turns out to be enabled anyway.
- **Binary quantization (`binary_quantize` + Hamming, then rerank by full vector):** saves storage but not needed below a few hundred thousand rows; keep as the year-three option.
- **Local embedding on the laptop only:** breaks query-time search when the laptop is off.
- **voyage-4-nano locally + voyage-4-lite on Vercel (shared space):** attractive on paper, but no ONNX build, so the Node agent would need llama.cpp/Ollama with GGUF and a GPU or heavy CPU; revisit if an ONNX port appears.
- **Screenshot embeddings (CLIP/SigLIP, `voyage-multimodal-3.5`, ColPali/ColQwen):**
  - Two 1080p monitors are ~4M pixels a capture, ~150 captures a day, so ~0.6–1B pixels a day; at $0.60 per billion pixels that is ~$11–18 a month once the 150B free pixels run out (~5–8 months) [read: Voyage pricing; volume is my estimate].
  - Screenshots are deleted after 30 days, so older image vectors point at nothing the user can open.
  - ColPali-style late interaction keeps hundreds to ~1,000 vectors per page, which would exceed the 1 GB budget within weeks.
  - The Sonnet capture already turns pixels into text; questions are about meetings, tasks and promises, which are textual.
  - Revisit only for "find the screen that looked like X" queries, and then with a local SigLIP on the RTX 5050 under Windows, not in WSL.
- **Cohere Rerank:** the reranker in Anthropic's study; similar price; Voyage keeps one vendor and is on Vercel AI Gateway.
- **Pure agentic keyword search without vectors:** reaches "over 90%" of RAG [abstract]; vectors are cheap enough here to keep the last 10%.

## 9. Open questions for the owner

1. Can the Vercel-Marketplace Neon project enable Lakebase Search on the Free plan? Test with `CREATE EXTENSION lakebase_text;` on a branch (one minute, no cost).
2. Which Postgres version does the Marketplace project run? Lakebase needs 16+; `rum` stops at 17.
3. Is sending activity text to Voyage acceptable, or should we take the local EmbeddingGemma path and its cold-start cost?
4. Answer model: A (metered Haiku/Sonnet), B (laptop relay) or C (hybrid)? Owner decides; my recommendation is C with Haiku 5.5 as the fallback, matching section 1.
5. Is Haiku 5.5 in Vercel AI Gateway's free-credit model list? Check the catalog with the free-tier filter.
6. How long should OCR text stay in Neon: 90 days, a year, or never (summary only)?
7. Do we accept batching writes every 20–30 minutes to protect the 100 CU-hour cap, which makes the dashboard up to 30 minutes stale?
8. Voyage free tokens: one-time or recurring? Not stated on the pricing page.
9. Do the owner's screens include non-English text often enough to need a second `simple` tsvector or a multilingual check of voyage-4?

## Sources

- Neon extensions list: https://neon.com/docs/extensions/pg-extensions [read]
- Neon pricing and plans: https://neon.com/pricing, https://neon.com/docs/introduction/plans.md [read]
- Lakebase Search overview: https://neon.com/docs/ai/lakebase-search.md [read]
- lakebase_text reference: https://neon.com/docs/extensions/lakebase-text [read]
- Lakebase vector + BM25 guide: https://neon.com/guides/lakebase-vector-bm25-search.md [read]
- Neon hybrid RRF guide: https://neon.com/guides/hybrid-search-postgres-bm25-vector-rrf [read]
- Lakebase Search launch post (2026-07-02): https://neon.com/blog/lakebase-search-on-neon [read]
- Neon AI Gateway: https://neon.com/docs/ai-gateway.md [read]
- pgvector README: https://github.com/pgvector/pgvector [read]
- Anthropic contextual retrieval: https://www.anthropic.com/engineering/contextual-retrieval [read]
- Claude Haiku 5.5 overview and pricing: https://platform.claude.com/docs/en/models/haiku-5-5/overview, https://platform.claude.com/docs/en/about-claude/pricing [read]
- Voyage pricing: https://docs.voyageai.com/docs/pricing [read]
- voyage-4-nano card: https://huggingface.co/voyageai/voyage-4-nano [read]
- Vercel rerank-3 changelog: https://vercel.com/changelog/voyage-rerank-3-and-rerank-3-lite-are-now-available-on-ai-gateway [read]
- EmbeddingGemma: https://huggingface.co/blog/embeddinggemma [read], https://arxiv.org/pdf/2509.20354 [abstract]
- LongMemEval: https://arxiv.org/html/2410.10813v2 [read, first 100k characters]
- Keyword agentic search: https://arxiv.org/abs/2602.23368 [abstract]
- Is Agentic RAG worth it?: https://arxiv.org/abs/2601.07711 [abstract]
- Elastic hybrid retrieval on BEIR: https://www.elastic.co/search-labs/blog/improving-information-retrieval-elastic-stack-hybrid [secondary]
- Vercel AI Gateway pricing: https://vercel.com/docs/ai-gateway/pricing [secondary]
- Voyage rerank-3 benchmark claims: https://openrouter.ai/voyageai/rerank-3 [secondary]
