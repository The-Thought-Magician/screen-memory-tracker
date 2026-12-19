# How screen-memory and lifelog systems retrieve memory

Researched 2026-12-19 as one of four parallel memory-layer studies.
Angle: what shipped screen-memory products and lifelog research systems actually store and retrieve, and what users complain about.

## Answer first

The rejected baseline, full-text search plus filters and then an LLM reading dated rows, is close to what shipped screen-memory products actually run today.
screenpipe's current MCP server is SQLite FTS5 plus time, app and window filters, with no embedding tool in the code I read, and it tells the model to call a time-range activity summary first.
Microsoft Recall's database, as reverse-engineered by TotalRecall, is built around an FTS5 table over window title and OCR text, with a semantic vector index beside it.
The systems that do better than that baseline in published evaluations add eight things on top of it, not instead of it:

1. Retrieve events (10-60 minute sessions), not single captures.
2. Keep hour and day rollups above the events.
3. Keep an entity table (people, documents, projects, promises) linked to events.
4. Let the model plan the query first: a time window, filters and a tool choice.
5. Fuse keyword and vector search (reciprocal rank fusion).
6. Expand to neighbouring events for "what happened before or after".
7. Compute counts, durations and "last time" in code, not in the model.
8. Optionally re-check top candidates against the stored screenshot while it still exists.

Two constraints in our setup decide which of these fit, and the owner must settle them (see Open questions).
First, `claude -p` has no embeddings, so vectors need a separate source.
Second, `claude -p` runs on the laptop, so the Vercel dashboard cannot call it directly to answer a question.

## Evidence labels

- **Full**: I read the full text or the source code.
- **Partial**: I extracted the PDF text and read the method and results sections, not every page.
- **Abstract**: I read the abstract or summary only.
- **Secondary**: from reviews, press or third-party write-ups.

## Shipped products and open-source projects

### screenpipe (open source, active in 2026)

Capture is event-driven: app switches, clicks, typing pauses and scrolling trigger a screenshot, with an idle fallback ([README](https://github.com/screenpipe/screenpipe), Full).
Text comes from the OS accessibility tree first, with OCR only as a fallback (README, Full).
Storage is local SQLite with FTS5 and media files on disk ([architecture docs](https://docs.screenpipe.com/architecture), Full).
The README and architecture page do not mention embeddings or vector search.
Older mirrors still advertise "semantic search using embeddings", so it was probably dropped or never became core, but I found no changelog saying why (Secondary).
The MCP server's tools are `search-content`, `keyword-search`, `search-elements`, `activity-summary`, `frame-context`, `get-screenshot`, meeting tools and others ([index.ts](https://raw.githubusercontent.com/screenpipe/screenpipe/main/packages/screenpipe-mcp/src/index.ts), Full for the first 100K characters).
Its tool descriptions carry the retrieval strategy, and these are the most useful lines in this whole survey:

- `activity-summary`: "This is almost always the right first call for time-range questions — usually sufficient without follow-up searches."
- `search-content`: "Start with limit=5, increase only if needed" and "DO NOT USE for: broad questions like 'what was I doing?'".
- Usage guide: "Always provide start_time — without it, search scans the entire history."
- Usage guide: "Don't use q for audio — transcriptions are noisy, q filters too aggressively."

So screenpipe's answer to fuzzy recall is an agent that picks a time window, reads a pre-aggregated summary of that window, and only then does keyword search.
User complaints are CPU, disk and battery from continuous capture, and search quality bounded by OCR and transcription quality ([PromptQuorum review](https://www.promptquorum.com/power-local-llm/screenpipe-review), Secondary, not hands-on).

### Microsoft Recall (Windows 11 Copilot+ PCs, GA April 2025)

Snapshots are taken "every few seconds and when the content of your active window changes" ([support page](https://support.microsoft.com/en-us/windows/retrace-your-steps-with-recall-aa03f8a0-a78b-4b3e-b0a1-2eb8ac48701c), Full).
Search returns two lists, "text matches" and "visual matches", and you can "describe how you remember something" (support page, Full).
The semantic index turns images and text into vectors, encrypted with keys inside a VBS enclave, and all queries run inside the enclave ([security architecture blog](https://blogs.windows.com/windowsexperience/2024/09/27/update-on-recall-security-and-privacy-architecture/), Secondary via search summary).
TotalRecall's reverse engineering lists the schema of `ukg.db` ([TotalRecall](https://github.com/xaitax/TotalRecall), Secondary: the schema is inferred from a DLL, not documented by Microsoft):

- `WindowCapture` with window title, timestamp, dwell time, activation URI (deep link).
- `WindowCaptureTextIndex`, an FTS5 table over window title and OCR text.
- `App`, `Web`, `File` and `Topic` lookup tables joined to captures through relation tables.
- `AppDwellTime`, `WebDomainDwellTime`, `SearchHistory`, `SearchFeedback`.

That is keyword search plus a structured entity layer plus precomputed dwell-time aggregates, with vectors as a second channel.
The UserActivity API lets apps register deep links so a result can reopen the document ([Recall overview](https://learn.microsoft.com/en-us/windows/ai/recall/), Full).
Reviewers found search inconsistent: it found typed text and deadlines, but missed an article left open ten minutes, found only one of two browser stories, and capped results at about eight ([PCWorld hands-on](https://www.pcworld.com/article/2535272/microsoft-recall-windows-ai-tested-hands-on.html), Full).
Early testers said OCR text search worked and image-content search did not (The Register, Secondary).
The sensitive-information filter still let passwords and card numbers through after the relaunch ([BetaNews 2025](https://betanews.com/2025/08/04/microsoft-recall-is-bad-at-filtering-sensitive-information/), Secondary).

### Rewind / Limitless (dead)

Meta acquired Limitless in December 2025 and the Rewind Mac app stopped capturing on 2025-12-19 ([9to5Mac](https://9to5mac.com/2025/12/05/rewind-limitless-meta-acquisition/), Secondary).
I found no primary description of how Ask Rewind retrieved context.
An early adopter wrote that Ask Rewind "always walked the line of the accuracy needed for reliable use", that users could not see or tune how their data was marshalled, and that the top two reasons people quit were heat and battery, then "the LLM features weren't good enough" ([Schreiber](https://andrewschreiber.substack.com/p/an-early-adopters-thoughts-on-rewindais), Full).

### Dayflow (open source macOS, 2025-2026), the closest analogue to our design

Dayflow batches screenshots (about one per minute) and sends them to a model in one call that returns timeline cards directly ([ClaudeTimelinePrompt.swift](https://github.com/JerryZLiu/Dayflow), Full).
Each card is one coherent activity of 10-60 minutes with start, end, category, title, summary, detailed summary, distractions and primary app or site.
The prompt passes the previous cards so a batch can extend the last card instead of opening a new one, and it says "Default to MERGING", split only when "the user's GOAL changes, not just their tool/app".
This is LLM event segmentation done at write time, the same idea as MyEachtra's events below, done with a model instead of a cosine threshold.
Dayflow supports Claude and Codex through their local CLIs, the same route as our `claude -p`.
Its chat tools are only `fetchTimeline(date)` and `fetchObservations(date)`, so retrieval is by day, with no search index at all ([ChatToolExecutor.swift](https://github.com/JerryZLiu/Dayflow), Full).
On the CLI path the chat prompt gives the model Bash and tells it to run `sqlite3` over the cards table, with rules such as "NEVER fabricate data", "Watch for truncation", and "scan titles + summaries for Twitter/X mentions; don't filter only on title" ([ChatPromptBuilder.swift](https://github.com/JerryZLiu/Dayflow), Full, grepped).
Chat memory is a single 10,000-character text blob ([DashboardChatMemoryStore.swift](https://github.com/JerryZLiu/Dayflow), Full).

### Pensieve / memos (open source)

OCR by default, optional VLM descriptions, local Jina v2 embeddings at 768 dimensions, SQLite or Postgres with pgvector ([README](https://github.com/arkohut/memos), Full).
Hybrid search fuses Postgres full-text (`ts_rank_cd`) and vector results with reciprocal rank fusion, k = 60, weight 0.7 for full-text and 0.3 for vectors ([search.py](https://github.com/arkohut/memos), Full for those functions).
The embedded text is the metadata key-value lines plus only the first 128 characters of OCR, so vectors carry the gist and full-text carries the detail.
This is the one surveyed project that already runs on Postgres with the stack we would use.

### Windrecorder, OpenRecall, RewindOS

Windrecorder screenshots every 3 seconds, indexes only when content changes, uses Windows OCR, and has optional image embeddings and LLM tag summaries ([README](https://github.com/yuka-friends/Windrecorder), Full of README, model not named).
OpenRecall advertises local OCR and "semantic search" but its README names no model or index (Full of README, details absent).
RewindOS fuses FTS5 and Ollama embeddings with reciprocal rank fusion, and its chat runs on Claude Code with inline citations back to screenshots ([README](https://github.com/jaypopat/rewindos), Full of README).

### Google Pixel Screenshots

Gemini Nano reads each saved screenshot and stores extracted fields (addresses, dates, tasks) and source app, and search is natural language ([Google Store](https://store.google.com/us/magazine/pixel-screenshots?hl=en-US), Secondary).
A later update moved part of the processing off-device behind a toggle ([Android Authority](https://www.androidauthority.com/google-made-me-turn-off-pixel-screenshots-3680197/), Secondary).
Apple's on-device personal-context index: no useful primary source found.

## Research systems and benchmarks

### Lifelog Search Challenge (LSC) and NTCIR Lifelog

The 2022-2024 LSC review found that "no single retrieval technique or design choice conclusively predicted system performance", that embedding retrieval correlated with score in 2022 but not after (saturation), that recall was the strongest predictor for ad-hoc tasks, and that LLM conversational methods had unclear impact ([review, arXiv 2506.06743](https://arxiv.org/html/2506.06743v2), Full for the first two-thirds).
MyScéal, the top LSC system 2020-2022, offered "before", "during" and "after" query boxes and showed results as triplets in temporal context ([MyEachtra paper](https://doras.dcu.ie/29497/1/3592573.3593100.pdf), Partial).
E-Myscéal (LSC'22) was the embedding-based version, and its successor MyEachtra made events the retrieval unit, cutting at semantic-location changes or a CLIP cosine distance above 0.3, pooling image embeddings per event, and summing the similarity with TF-IDF, time and GPS filter scores in Elasticsearch (Partial).
For known-item queries, showing the top 3 events was enough to find the target (Partial).
T-EAGLE (LSC'25) captions sequences of frames with a video model, embeds the captions with Stella, and treats "temporal action as documents" so visually similar events with different meaning separate.
GPT-4 then answers from narratives of the top-k sequences ([T-EAGLE](https://doras.dcu.ie/31772/1/3729459.3748691.pdf), Partial).
LifeIR (NTCIR-18) measured each stage ([arXiv 2505.20987](https://arxiv.org/html/2505.20987v1), Full):

| Stage added | MAP |
|---|---|
| LLM query rewriting (baseline) | 0.149 |
| + multimodal LLM filtering of candidates | 0.191 |
| + timestamp expansion | 0.189 (no gain) |
| + single-round event expansion | 0.210 |
| + multi-round event expansion | 0.265 |

Other top systems named in the review (all from the review, Full for that part): Memento 2.0 used a weighted CLIP ensemble, Memento 4.0 and MemoriEase added RAG with GPT-3.5 and Mistral 7B, and LifeSeeker, MyScéal and LIFEXPLORE stayed among the top ad-hoc scorers across years.
Captioning frames with a VLM and searching the captions with a text embedder beat CLIP-style image embeddings, 0.71 against 0.57-0.58 P@10 for the best single-caption setup, with one user and 10 topics ([arXiv 2510.04010](https://arxiv.org/html/2510.04010v1), Full).

### Lifelog question answering

OpenLifelogQA has 14,187 questions over 27,705 event descriptions, about 54 events per day, split into atomic, temporal (before/after a known event, 1,233 questions) and aggregation types ([Tran et al., ICMR'25](https://doras.dcu.ie/31395/1/3731715.3733263%20%281%29.pdf), Partial).
Each event is stored as a dated sentence such as "From 05:01 PM to 05:54 PM on March 15, 2020, I finish checking and prepare dinner at Home", retrieval is filtered by the question's date, and the dense retriever (Stella 1.5B) beat BM25 at Recall@1, 37.65% against 22.99% (Partial).
The authors blame BM25's loss on date and time format mismatch ("9:24 PM vs 21:24") and on questions that name only a time (Partial).
Aggregation questions were the hardest type, and even with oracle contexts the 7-8B models "cannot always" answer correctly (Partial).
TimelineQA found that table-QA, given the right evidence rows, beats retrieval-augmented QA on aggregate questions (59% at best), and that accuracy fell from 85.1% to 4.3% as the number of evidence records grew ([arXiv 2306.01069](https://arxiv.org/pdf/2306.01069), Partial; 2023, older models).

### Screen-memory agents and egocentric memory

MIRIX captures a screenshot every 1.5 seconds, drops near-duplicates, and runs a memory update every 20 unique screenshots with Gemini 2.5 Flash ([arXiv 2507.07957](https://arxiv.org/html/2507.07957), Full).
It writes into six typed stores.
Episodic entries carry event type, summary, details, actor and timestamp, and semantic entries hold named entities.
Retrieval first has the model write a "current topic", then pulls the top 10 from each store by embedding, BM25 or string match.
On ScreenshotVQA it scored 0.595 against 0.441 for SigLIP image RAG and 0.117 for Gemini long context, with 15.9 MB of storage against 15 GB for the image index.
Caveat: 87 questions over data from 3 students.
EgoGraph replaces hour and day summaries with an entity graph (person, location, object, event) where each node keeps a list of timestamps, filters to facts at or before the query time, and lets the model resolve "yesterday" against the query time ([arXiv 2602.23709](https://arxiv.org/html/2602.23709v1), Full).
It scored 45.8% on EgoLifeQA against 36.0% for the hierarchical-summary baseline, and in its ablation time filtering added 1.6 points and the full model 6.6 points over the plain graph.
Plain GPT-4o long context fell from 43.1% to 8.8% as a week of data passed the context limit.
A December 2026 preprint found that on dense product screens even frontier captions trail the screenshot itself by about 20 points ([arXiv 2612.16433](https://arxiv.org/abs/2612.16433), Abstract).

## Comparison table

| System | Retrieval unit | Text source | Index | Time handling | Answer step |
|---|---|---|---|---|---|
| screenpipe | Frame, plus activity summary per range | Accessibility tree, OCR fallback | SQLite FTS5, no vectors | start/end filters, "always provide start_time" | Any MCP client, summary first then keyword |
| Microsoft Recall | Snapshot | OCR, image understanding | FTS5 + encrypted semantic vectors + app/web/file/topic tables | Timeline segments, dwell-time tables | None, list of matches |
| Rewind (dead) | Frame | OCR, audio | Not published | Timeline scrubber | Ask Rewind via cloud LLM, judged unreliable |
| Dayflow | 10-60 min LLM card | Screenshots to model | None, cards by day | Day boundary 4 AM | Claude/Codex CLI runs sqlite3 over cards |
| Pensieve | Screenshot | OCR, optional VLM | Postgres tsvector + pgvector, RRF 0.7/0.3 | Time filters | None built in |
| MyEachtra (LSC) | Event (location or CLIP-distance cut) | CLIP, OCR, metadata | Elasticsearch, summed scores | before/during/after boxes | Interactive user |
| T-EAGLE (LSC'25) | Frame sequence | Video captions | Text embeddings (Stella) | Action captions carry order | GPT-4 over top-k narratives |
| OpenLifelogQA RAG | Event sentence | Human event descriptions | Elasticsearch dense + date filter | Date filter, times inside text | Llama/Mistral 7-8B |
| MIRIX | Typed memory entries | Screenshots to Gemini | Embedding, BM25, string per store | Timestamps on episodic entries | Topic-first retrieval, top 10 per store |
| EgoGraph | Entity node with timestamp list | Video captions | Vector top-40 over nodes and edges | At-or-before filter, model resolves "yesterday" | LLM over subgraph |

## Techniques worth stealing for our constraints

Our constraints: Neon Postgres, Vercel, `claude -p` only for the model, about 150 captures a day, one user.
At 150 captures a day a year is about 55,000 capture rows and, at Dayflow-like granularity, maybe 8,000-12,000 event rows, which is small for Postgres.

1. **Events as the main retrieval unit.**
What: group consecutive captures into 10-60 minute activities, each a row with start, end, title, summary, apps, documents, people and capture IDs.
Why: MyEachtra, Dayflow, T-EAGLE, OpenLifelogQA and LifeIR all moved from frames to events, and LifeIR's biggest gain came from event expansion.
How here: the agent already calls `claude -p` per capture.
Pass the open event's title and summary with each capture and ask "continue or new event", as Dayflow passes previous cards.
Cost: a few hundred extra prompt tokens per call, no extra calls.
Risk: the model over-merges or over-splits.
Keep capture rows so events can be rebuilt.

2. **Dated, self-contained event text.**
What: write each event's searchable text as one sentence with its absolute local date and times, like "From 14:05 to 14:50 IST on 2026-12-18 ...".
Why: OpenLifelogQA's retriever failed on date-format mismatch.
StaleBench in the prior doc found dates shown to the reader recover most staleness errors.
Cost: nothing.

3. **Hour and day rollups as the first thing the model reads.**
What: a day row (the daily digest we already build) and optionally hour rows, each linking to its events.
Why: screenpipe's guidance says the range summary is "almost always the right first call".
EgoRAG-style hierarchies are the standard egocentric baseline.
Risk: EgoGraph beat pure hierarchical summaries by about 10 points, so rollups are an entry point, not the whole memory.

4. **An entity table for people, documents, projects and promises.**
What: normalised rows for each person, document/URL and action item, linked to the events where they appear, with first-seen and last-seen times.
Why: "what did I promise Y" and "when did I last work on X" are entity lookups.
Recall keeps App/Web/File/Topic tables, MIRIX keeps a semantic store, EgoGraph keeps per-entity timestamp lists.
How here: the per-capture JSON already returns people, documents and action items.
Code upserts them, so no extra model call.
Risk: name variants ("Sam", "Samuel K") need a merge step.
Start with exact match plus a manual alias table.

5. **A planner step before search.**
What: the model turns the question into a time window, entity names, keywords and which tool to use, then code runs the query.
Why: screenpipe's "always provide start_time", EgoGraph's model-resolved "yesterday", MIRIX's topic-first retrieval, and LifeIR's query rewriting.
Rule from the prior doc that transfers: code turns "last week" into absolute bounds given today's date and IST, and the model never subtracts dates.

6. **Keyword plus vector search fused with reciprocal rank fusion, if a vector source is chosen.**
What: Postgres full-text over event text and entity names, pgvector over event text, fused with RRF.
Why: Pensieve does exactly this on Postgres (k = 60, 0.7/0.3).
OpenLifelogQA found dense beat BM25 at Recall@1.
Recall runs both channels.
Blocker: `claude -p` gives no embeddings, see Open questions.
If vectors are chosen, embed at the event level (roughly 10,000 rows a year), not per capture, and check Neon's current free-tier storage limit first.
Fallback without vectors: Postgres full-text with synonyms from the planner (the model writes 3-5 alternative keywords), which is what screenpipe ships.

7. **Neighbour expansion for "before" and "after" questions.**
What: once the anchor event is found, fetch the previous and next N events by start time (`LAG`/`LEAD` or a simple ordered query).
Why: MyScéal's before/during/after design and LifeIR's event expansion.
LifeIR also showed that expanding by raw timestamps alone did not help, so expand by events.

8. **Code for counts, durations and "last time".**
What: SQL answers "how long", "how many times" and "when did I last".
The model only explains.
Why: TimelineQA accuracy fell from 85.1% to 4.3% as evidence rows grew.
OpenLifelogQA found aggregation the hardest type.
The prior doc's rule "the model never compares times" transfers whole.

9. **Agentic read-only SQL as the answer loop.**
What: give `claude -p` a small set of read-only tools or a read-only SQL role over the events, rollups and entities, as Dayflow does with `sqlite3`.
Why: Dayflow ships this on the same CLI.
Screenpipe ships the same idea as MCP tools.
Risk: fabricated rows.
Copy Dayflow's "NEVER fabricate data" rule and require cited event IDs that code checks.

10. **Screenshot re-check within 30 days.**
What: for the top 3-5 candidate events still inside the 30-day window, let the laptop's `claude -p` look at one stored screenshot to confirm.
Why: LifeIR's multimodal filter added about 28% MAP.
The pixel-memory preprint found captions trail screenshots by about 20 points on dense screens.
Cost: extra quota per question.
Use only when the text answer is low-confidence.

## Techniques that do not fit, and why

- **CLIP or SigLIP image embeddings**: Our per-capture JSON is already a caption, captions beat CLIP in the lifelog study, MIRIX's image index was 1,000 times larger and less accurate, and images never leave the laptop.
- **Continuous capture at seconds-level (Recall, Windrecorder, screenpipe, MIRIX)**: The top user complaint across Rewind and screenpipe is heat, battery and disk.
Our 2-minute change-gated capture already avoids it.
- **Accessibility-tree text (screenpipe, Dayflow's log)**: Needs a Windows-side UI Automation reader outside WSL.
Worth a later look for exact names and URLs, not needed for the memory layer.
- **LLM-maintained memory blocks (MIRIX core memory, Dayflow's 10K chat blob, Letta-style)**: The model rewrites memory without a source link, which the prior doc rejected for good reason.
Keep derived rows regenerable from capture rows instead.
- **A full temporal knowledge graph (EgoGraph, Graphiti)**: Its gain came from entity timestamp lists and time filtering, which two Postgres tables give.
A graph database adds cost for one user.
- **Long context over everything**: MIRIX's and EgoGraph's long-context baselines collapsed past a few days.
A year of events will not fit.
- **On-device enclave security (Recall)**: Not applicable to a Vercel dashboard.
Passkey login and keeping images local cover our threat model.

## What transfers from the prior agent-memory research

Transfers:

- Raw rows are immutable and every derived row (event, rollup, entity) is rebuildable from them.
- Code computes dates, windows, gaps and counts.
The model never subtracts times.
- Show absolute dates in every line the model reads.
- Filter first, then hand the model a few dated rows.
LongMemEval's small-model collapse in the prior doc and the long-context baselines in MIRIX and EgoGraph agree.
- Treat screen text as untrusted data with no tool authority (prompt injection from on-screen text is real here, Dayflow's prompt says the same).

Does not transfer:

- The no-vectors stance: fuzzy recall ("the design spec meeting") is where dense retrieval beats keywords, unlike exact bookkeeping.
- Byte-determinism: we hash nothing, so model-written event text is acceptable as long as it links back to capture IDs.
- Hard retraction semantics: one user, no tenants, no withdrawal events.
- One caveat remains: summaries are kept forever but screenshots are deleted after 30 days, so an old summary can never be re-checked against its source.
Store the model's confidence with it.

## Open questions for the owner

1. Where do embeddings come from, if anywhere: a small local model on the laptop (no quota, some CPU), a metered embeddings API key (cheap but a second provider), or no vectors (FTS plus planner synonyms)?
The query must be embedded with the same model at search time, which means Vercel needs it too, or questions must go through the laptop.
2. Where does the answer step run, given that `claude -p` is on the laptop?
Options are a question queue in Neon that the laptop agent answers (laptop must be on), or a second model on Vercel, which conflicts with "`claude -p` only".
3. Should event segmentation happen inline in each capture call (cheap, sees only the open event) or in a batch every 15-30 minutes like Dayflow (one more call, sees the whole window)?
4. Do we build a small test set of real questions (say 30, written by the owner after two weeks of data) to compare options, since no public benchmark covers desktop screen recall at our granularity?
5. Should the planner and answer step be allowed raw read-only SQL, as Dayflow does, or only fixed tools, as screenpipe does?

## Sources not reachable or not found

- Rewind's retrieval design: no primary source found.
- Microsoft's semantic index engine and embedding model: not documented.
- screenpipe's reason for dropping embeddings: not found.
- Apple's on-device personal-context index: no primary source found.
- ScreenAI and similar screen-understanding papers: skipped, since they address reading a screen, which `claude -p` already does, not retrieval.
