# 06 Fact check (second wave)

Checked on 2026-12-19 against primary sources and, where safe, on the local machine.
Each fact carries one label: **verified locally**, **verified in docs**, or **unverified**.
"Secondary" means the claim comes from a search summary or third-party page, not a page I read.

## Two findings that change the plan

1. `--bare` cannot use the Claude subscription: it reads only `ANTHROPIC_API_KEY` or an `apiKeyHelper`, never the OAuth login.
The clean subscription call is `--safe-mode` plus explicit flags (section 1).
2. The Consumer Terms ban scripted access except through an API key or where Anthropic "explicitly permits it", while the help center says `claude -p` on a plan draws from plan limits.
Whether a 24/7 capture loop on a Max subscription is allowed is an open conflict for the owner (section 2).

## 1. `claude -p` headless mode

### Local test setup

- Installed version is `2.1.353 (Claude Code)`. **Verified locally** (`claude --version`).
- Test image: a 400x100 PNG with the text `SMT 4271`, generated with Node in `scratch/` and deleted afterwards.
- Two model calls were made, both with `--model claude-sonnet-5-5 --effort low`.

### Results of the two calls

| Path | Flags that differ | Read the image? | Turns | Wall time | API time | Cost (list-price estimate) | Tokens (cache write / cache read) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A: file path + Read tool | `--tools Read --allowedTools Read`, prompt names `./test.png` | Yes, returned `SMT 4271` | 3 of `--max-turns 3` | 3.67 s | 2.26 s | $0.0234 | 5,362 / 5,199 |
| B: stream-json base64 image block | `--tools "" --input-format stream-json --output-format stream-json --verbose` | Yes, returned `SMT 4271` | 2 | 2.41 s | 1.47 s | $0.0143 | 3,403 / 1,067 |

Shared flags: `-p --safe-mode --strict-mcp-config --no-session-persistence --max-turns 3 --json-schema '{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}'`.

- Both paths read the image and filled `structured_output` with `{"text":"SMT 4271"}`. **Verified locally.**
- Path B is about 40% cheaper and about 1.3 s faster than path A, because it skips the Read tool turn and loads no tool definitions. **Verified locally.**
- Path A used all 3 allowed turns (Read, StructuredOutput, finish), so it needs `--max-turns` of at least 3, better 4. **Verified locally.**
- Startup overhead (wall time minus `duration_ms`) was about 1.0-1.3 s per call. **Verified locally.**
- Peak memory per call was about 170 MB (`maxrss` 168-177 MB). **Verified locally.**
- In path B the `system/init` event listed only the `StructuredOutput` tool and no MCP servers. **Verified locally.**
- The system prompt was only about 3.4k-5.4k tokens, which shows the owner's large global `CLAUDE.md`, skills and MCP servers were not loaded under `--safe-mode`. **Verified locally.**
- `modelUsage` reported `contextWindow: 1000000` and `maxOutputTokens: 128000` for `claude-sonnet-5-5` on the subscription login. **Verified locally.**

### Flags

- Images: pass them as base64 `image` blocks in a stream-json user message, shape `{"type":"user","message":{"role":"user","content":[{"type":"text",...},{"type":"image","source":{"type":"base64","media_type":"image/png","data":...}}]},"parent_tool_use_id":null}`. **Verified in docs** ([streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)) **and locally.**
- A file path in the prompt with `Read` allowed also works, at the cost of one extra turn. **Verified locally.**
- Piped stdin is capped at 10 MB, which bounds two base64 PNGs per call; resize or use JPEG/WebP if screenshots get large. **Verified in docs** ([headless](https://code.claude.com/docs/en/headless)).
- Exact model id for Sonnet 5.5 is `claude-sonnet-5-5`; the `sonnet` alias resolves to Sonnet 5.5 on the Anthropic API. **Verified in docs** ([models overview](https://platform.claude.com/docs/en/about-claude/models/overview), [model config](https://code.claude.com/docs/en/model-config)) **and locally.**
- Structured output: `--output-format json --json-schema '<schema>'` puts the result in `structured_output`; the field is absent if the run ends without valid output. **Verified in docs** ([headless](https://code.claude.com/docs/en/headless)) **and locally.**
- A usage-limit or sign-in failure returns `is_error: true` while `subtype` still says `success`, so the agent must check `is_error` first. **Verified in docs** ([headless](https://code.claude.com/docs/en/headless)).
- `--max-turns N` limits agentic turns in print mode; it is in the CLI reference but not in `claude --help` for 2.1.353. **Verified in docs** ([CLI reference](https://code.claude.com/docs/en/cli-reference)); accepted locally.
- `--tools ""` disables all built-in tools; `--disallowedTools "mcp__*"` is needed to block MCP tools too. **Verified in docs** ([CLI reference](https://code.claude.com/docs/en/cli-reference)) **and locally.**
- `--no-session-persistence` stops writing sessions to disk (print mode only). **Verified in docs and locally** (`claude --help`).
- `--strict-mcp-config` skips MCP servers from `.mcp.json`, `~/.claude.json` and plugins. **Verified in docs and locally.**
- `--safe-mode` disables CLAUDE.md, skills, plugins, hooks, MCP servers, custom agents and output styles, while auth, model choice and built-in tools work normally. **Verified in docs** ([CLI reference](https://code.claude.com/docs/en/cli-reference)) **and locally** (`claude --help`).
- `--safe-mode` is documented as a troubleshooting flag, so its long-term behaviour for scripted use is not promised. **Verified in docs.**
- `--bare` skips hooks, LSP, plugin sync, auto-memory and CLAUDE.md discovery, but "Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper via --settings (OAuth and keychain are never read)". **Verified locally** (`claude --help`) **and in docs** ([headless](https://code.claude.com/docs/en/headless)).
- The docs say `--bare` "will become the default for `-p` in a future release", which would break subscription-login `-p` calls unless they pass a flag to opt out. **Verified in docs**; the opt-out flag is **unverified**.
- `--setting-sources` takes `user,project,local`; whether an empty value also skips CLAUDE.md is **unverified**.
- `--system-prompt` replaces the default prompt and would shrink each call further; not tested. **Verified in docs.**
- Without `--bare`, `-p` runs project hooks and `.mcp.json` servers in the working directory with no trust prompt, so the agent should run from a clean folder. **Verified in docs** ([headless](https://code.claude.com/docs/en/headless)).

### Image token cost for real screenshots

- Sonnet 5.5 is on the high-resolution tier (long edge up to 2,576 px, up to 4,784 visual tokens), cost `ceil(w/28) x ceil(h/28)`. **Verified in docs** ([vision](https://platform.claude.com/docs/en/build-with-claude/vision)).
- A 1920x1080 screenshot is 2,691 visual tokens, so two monitors are about 5.4k tokens per call. **Verified in docs.**
- Downscaling each screenshot to 1456x819 first brings it to 1,560 tokens, about 3.1k for two. **Verified in docs** (standard-tier row of the same table).

## 2. Subscription limits and terms

### How limits work

- Pro and Max have a five-hour session limit and a weekly limit, shared across claude.ai, Claude Code and IDE use. **Verified in docs** ([Claude Code with Pro or Max](https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan)).
- The Max article says "five times the Pro plan's usage every five hours and every week", a weekly limit across all models, and a separate weekly limit for Fable. **Verified in docs** ([What is the Max plan?](https://support.claude.com/en/articles/11049741)).
- The current Max article names no Sonnet-only weekly limit; third-party claims of one look stale. **Verified in docs** (absence on that page).
- No official page gives token or message numbers per window, or says how much images count. **Unverified.**
- Whether 200-300 Sonnet calls a day with two screenshots fits beside normal coding is **unverified**; measure one full day in Settings > Usage before committing.

### `claude -p` on a subscription

- "When you're signed in with your Claude plan, the Claude Agent SDK and `claude -p` still draw from your subscription limits" (update of 2026-10-07). **Verified in docs** ([Agent SDK with your plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)).
- The separate Agent SDK credit announced for June 2026 was paused and is not available. **Verified in docs** (same article, 2026-06-15 update).

### Terms: an unresolved conflict

- Consumer Terms section 3(7) prohibits accessing the Services "through automated or non-human means, whether through a bot, script, or otherwise", "except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it" (effective 2025-10-08). **Verified in docs** ([Consumer Terms](https://www.anthropic.com/legal/consumer-terms)).
- The Claude Code legal page says "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK", and OAuth is "designed to support ordinary use of Claude Code". **Verified in docs** ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- Whether an unattended loop of 200-300 calls a day counts as "explicitly permitted" or "ordinary, individual usage" is not stated anywhere. **Unverified; owner decision.**

### The API-key route

- Max includes $100 of monthly API credits (Ultra $200), claimed by linking a Console organization; they cover the Claude API, Managed Agents, the Agent SDK, and `claude -p` run with that organization's API key. **Verified in docs** ([monthly API credits](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)).
- Credits do not roll over, interactive Claude Code does not use them, and requests stop when they run out unless the organization has purchased credits. **Verified in docs.**
- With that key, `--bare` works and the call falls under the Terms' API-key exception. **Verified in docs** (headless and Consumer Terms); not run locally.
- Rough cost per capture at list price on Sonnet 5.5 ($2 in, $10 out, cache read 5%): 5.4k image tokens $0.0108, about 0.5k prompt text $0.001, about 4.5k cached system prompt $0.0005, about 0.6k output $0.006, total about $0.018. **Arithmetic from docs prices; token counts are estimates.**
- At 250 calls a day that is about $4.5 a day, about $135 a month, above the $100 credit.
- With screenshots downscaled to 1456x819, it is about $0.014 a call, about $103 a month, roughly at the credit.
- On Haiku 5.5 ($0.10 in, $0.50 out up to 100k prompt tokens) the same load is under $10 a month. **Arithmetic from docs prices.**

### 1M context on the subscription

- Sonnet 5 and later run with the 1M window by default with no `[1m]` suffix. **Verified in docs** ([model config](https://code.claude.com/docs/en/model-config)).
- The plan table on that page covers only the 4.6 models, where Sonnet 1M needs usage credits on every plan; it says nothing about Sonnet 5.5 on subscriptions. **Verified in docs.**
- The local subscription call reported `contextWindow: 1000000` for `claude-sonnet-5-5`. **Verified locally**; whether long prompts draw extra usage or credits is **unverified**.

## 3. Neon on the Vercel Marketplace, Free plan

- Free plan: 100 projects, 1 GB storage per project and 20 GB per account. **Verified in docs** ([plans](https://neon.com/docs/introduction/plans)).
- Compute: 100 CU-hours per project per month, "enough to run a 0.25 CU compute in a project for 400 hours/month", autoscaling up to 2 CU. **Verified in docs.**
- Scale to zero after 5 minutes of inactivity, which "cannot disable" on Free. **Verified in docs.**
- Writes every 2 minutes keep the compute awake all the time: 0.25 CU x 720 h = 180 CU-hours a month, above the 100 cap, so writes must be batched (for example every 20-30 minutes). **Arithmetic from docs.**
- Other Free limits: 10 branches per project, 5 GB egress per project per month, 6 hours of restore history. **Verified in docs.**
- The Vercel-managed integration bills through Vercel and has you pick a plan at install; the page does not restate Free limits, so I assume they match. **Verified in docs** ([Vercel-managed integration](https://neon.com/docs/guides/vercel-managed-integration)); equal limits **unverified**.
- New Vercel-managed databases run Postgres 18 and the version cannot be chosen. **Verified in docs** (same page).
- Env vars: `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct), plus `PG*` parts. **Verified in docs.**
- Connections: a 0.25 CU compute has `max_connections` 112 (about 105 usable); the PgBouncer pooler accepts up to 10,000 client connections. **Verified in docs** ([connection pooling](https://neon.com/docs/connect/connection-pooling)).
- Serverless driver `@neondatabase/serverless`: HTTP `neon()` for single queries and non-interactive `sql.transaction()`, WebSocket `Pool`/`Client` for interactive transactions; Node 19 or later. **Verified in docs** ([serverless driver](https://neon.com/docs/serverless/serverless-driver)).
- pgvector is 0.8.7 on Postgres 14-19. **Verified in docs** ([extensions](https://neon.com/docs/extensions/pg-extensions)).
- `pg_trgm` 1.6 is available on Postgres 14-19. **Verified in docs.**
- `pg_search` (ParadeDB) is unavailable; the page points to Lakebase Search. **Verified in docs.**
- `rum` 1.3 exists only up to Postgres 17, so it is not available on the PG18 Marketplace database. **Verified in docs.**
- `lakebase_text` 0.1.3 (Postgres 16+) adds the `lakebase_bm25` index; `CREATE EXTENSION IF NOT EXISTS lakebase_text;`, query operator `<@>` (negative BM25 score, order ascending). **Verified in docs** ([lakebase_text](https://neon.com/docs/extensions/lakebase-text)).
- `lakebase_bm25.prefilter` defaults to `false` and `lakebase_bm25.default_limit` to 1000. **Verified in docs.**
- `lakebase_text` and `lakebase_vector` are in the default `shared_preload_libraries`. **Verified in docs** ([extensions](https://neon.com/docs/extensions/pg-extensions)).
- Whether Free projects can use Lakebase Search: no page names a plan restriction, and the launch post (2026-07-02) says both "beta" and "available to everyone". **Unverified**; test with `CREATE EXTENSION lakebase_text;` on a branch.
- Neon AI Gateway is "available on all plans, including Free" with prepaid credits, which settles the conflict noted in report 03. **Verified in docs** ([plans](https://neon.com/docs/introduction/plans)).

## 4. Voyage AI

- `voyage-4` costs $0.06 per million tokens and `voyage-4-lite` $0.02, each with 200M free tokens; `voyage-4-large` is $0.12. **Verified in docs** ([pricing](https://docs.voyageai.com/docs/pricing)).
- `rerank-3` costs $0.05 and `rerank-3-lite` $0.02 per million tokens, each with 200M free tokens; `rerank-2.5` and `rerank-2.5-lite` have no free tokens. **Verified in docs.**
- "The first 200 million tokens are free for every account"; whether that is one-time or monthly is not stated. **Unverified** ([FAQ](https://docs.voyageai.com/docs/faq)).
- Voyage can store and use API data for model training unless the account opts out; the dashboard toggle reads "Opted In" to "Opted Out", which suggests accounts start opted in. **Verified in docs** (FAQ); the default is inferred.
- Opting out needs a payment method on file and an organization Admin, so a free-only account cannot opt out. **Verified in docs.**
- After opt-out, direct API inputs get "zero-day retention" and are discarded after processing; only operational metadata is kept. **Verified in docs.**
- On MongoDB Atlas the same choice sits in Atlas Organization Settings. **Verified in docs** ([MongoDB](https://www.mongodb.com/docs/voyageai/management/model-training-data/)).

## 5. Vercel AI Gateway

- Sonnet 5.5 (`anthropic/claude-sonnet-5.5`): $2 input, $10 output, $0.10 cached input per million tokens. **Verified in docs** ([model page](https://vercel.com/ai-gateway/models/claude-sonnet-5.5)).
- Haiku 5.5 (`anthropic/claude-haiku-5.5`): $0.10 input, $0.50 output, $0.01 cached input per million tokens for prompts up to 100k tokens; larger prompts cost more. **Verified in docs** ([model page](https://vercel.com/ai-gateway/models/claude-haiku-5.5)); the higher tier's price is **unverified**.
- Both model pages say the model is not in the free tier and needs purchased credits; the free-tier list has no Claude model. **Verified in docs** ([free-tier filter](https://vercel.com/ai-gateway/models?freeTier=true)).
- So the monthly free credit cannot pay for Haiku or Sonnet, which settles question 5 of report 03.
- The free tier is a monthly included credit, ends once you buy credits, and needs a payment method on file. **Verified in docs** ([pricing](https://vercel.com/docs/ai-gateway/pricing), [FAQ](https://vercel.com/docs/ai-gateway/faq)).
- The "$5 a month" amount is not on either page I read. **Secondary** (search summary and community posts, some reporting the credit did not renew).
- No markup on tokens on free or paid tiers, BYOK included. **Verified in docs.**
- BYOK needs the paid tier: purchased credits and a positive balance; failed BYOK requests fall back to Vercel keys and bill your credits unless "No Fallback" is on ($0.20 per 1,000 requests). **Verified in docs.**
- Max monthly API credits are not added to the Gateway balance and do not replace the purchased-credit requirement for BYOK. **Verified in docs** ([pricing](https://vercel.com/docs/ai-gateway/pricing)).
- Calling the Anthropic API directly from Vercel with the linked Console key avoids both the Gateway credit requirement and the BYOK rule. **Inferred from the two pages above.**

## 6. Upstash Redis free tier

- Free: 500K commands a month (no daily cap listed), 250 MB data, 10 GB bandwidth a month, 1 database, 10 MB max request. **Verified in docs** ([Upstash pricing](https://upstash.com/pricing/redis)).
- 500K a month is about 16.6K commands a day on average. **Arithmetic.**
- A relay that polls one key every 5 seconds around the clock uses about 518K commands a month, the whole allowance, so the laptop should block on a list (`BLPOP` with a long timeout) or poll every 30-60 seconds. **Arithmetic.**
- Vercel's Redis page only points to Marketplace providers and gives no limits, so the Upstash plan limits apply. **Verified in docs** ([Redis on Vercel](https://vercel.com/docs/redis)); same limits through the Marketplace **unverified**.

## Still open for the owner

1. Is an unattended `claude -p` capture loop acceptable under the Consumer Terms, or should ingest move to the API key and the $100 monthly Max credit?
2. If the API key is used: Sonnet 5.5 with downscaled screenshots is about $100 a month at 250 calls a day, Haiku 5.5 under $10.
3. Run `CREATE EXTENSION lakebase_text;` on a Neon branch to settle BM25 on Free.
4. Measure one day of capture in Settings > Usage before trusting the subscription for 200-300 calls a day.
