# USAGE — token and cost report

The console answers "วันนี้ใช้ token ไปเท่าไร และคิดเป็นเงินเท่าไร" per day, model
and container. The numbers are not estimated from prompts: they are the counters
the provider itself returns, read by the AI proxy on the way back.

## Where the numbers actually come from

Every model call of every container goes through `/api/ai/<provider>/*`, because
that is where the real API key is attached (docs/AI-PROXY.md). The proxy already
streams the response body to the pane; it now **tee's** that body through a parser
that reads `usage` and changes nothing else.

```
pi ──request──▶ /api/ai/<provider>/… ──▶ provider
                     │                      │
                     │        ◀──response───┘   body carries usage counters
                     ▼
        tee'd through usage parser ──▶ append /data/usage.jsonl
                     │                        │
     bytes unchanged ▼                        ▼
                  browser              GET /api/usage → report
```

| Provider style | Where `usage` appears | What the harness does |
|---|---|---|
| OpenAI-compatible, non-stream | `body.usage` | reads it |
| OpenAI-compatible, stream | last chunk's `usage` — **only if** the request sets `stream_options.include_usage` | adds that flag to the request (`AI_STREAM_USAGE=1`) |
| Anthropic, stream | `message_start.usage` (input + cache) then `message_delta.usage` (output) | merges the two frames |
| Anthropic, non-stream | `body.usage` | reads it |

**The `include_usage` flag is the load-bearing part.** Without it a streaming
provider returns no counters at all, which is why an integration that only proxies
bytes cannot report anything. If a gateway rejects unknown fields, turn the switch
**"ขอ token usage ตอน stream"** off on that provider (⚙ → provider) — chat keeps
working, and only that provider's streamed calls are logged as "no usage".
`AI_STREAM_USAGE=0` disables it globally.

Accounting is per **protocol**, not per vendor: any `openai-completions` endpoint
(OpenAI, DeepSeek, Groq, Together, Fireworks, Mistral, xAI, OpenRouter, vLLM,
Ollama…) and any `anthropic-messages` endpoint is covered. Adding a provider is a
UI action, never a code change.

### What the counters mean

One canonical shape is stored, so costing is a single formula:

| Counter | Meaning |
|---|---|
| `input` | non-cached prompt tokens |
| `cacheRead` | prompt tokens served from the provider's cache |
| `cacheWrite` | prompt tokens written into the cache |
| `output` | completion tokens (includes `reasoning`) |
| `reasoning` | informational subset of `output`, not added on top |

OpenAI-compatible providers report `prompt_tokens` **including** cached tokens, so
the proxy subtracts `prompt_tokens_details.cached_tokens` (or DeepSeek's
`prompt_cache_hit_tokens`) to match Anthropic's semantics. That is why the stored
`input` can be smaller than what the provider calls the prompt.

## Cost, estimated spend, and "credit"

`usd` is **estimated spend**, computed when the entry is written:

```
usd = input×inputPrice + cacheRead×cacheReadPrice + cacheWrite×cacheWritePrice + output×outputPrice
      (prices are USD per million tokens)
```

A price is resolved in this order:

1. **manual `cost` on that model** — ⚙ → provider → expand *"ราคา (USD ต่อ 1M token)"*.
   Works for anything: fine-tunes, self-hosted, brand-new models, or a vendor
   whose direct price differs from OpenRouter's;
2. exact id in the catalogue (`openai/gpt-4o-mini`);
3. **same model under a different spelling** — separators, `-latest`, and
   date/build tails are normalised, so `claude-3-5-sonnet-latest` finds
   `anthropic/claude-3.5-sonnet` and `gemini-2.0-flash` finds
   `google/gemini-2.0-flash-001`. When several vendors carry the same name, the
   provider's baseUrl picks the vendor (`api.anthropic.com` → `anthropic`).
   Deliberately conservative: `gpt-4` never takes `gpt-4o`'s price, and a single
   digit version difference (`-4` vs `-6`) is treated as a different model;
4. otherwise **no price**: the call is counted in tokens, `usd` is `null`, and the
   report lists it under "ยังไม่มีราคา". A missing price is never shown as $0.

Matching cannot know every vendor alias, and model names change constantly — that
is what the manual price is for. No code change is needed for a new provider or a
new model name.

`cacheRead`/`cacheWrite` fall back to the input rate when the catalogue has no
separate price, so a cached call can never come out "free by accident".

The price **used at write time** is what the entry keeps: changing the catalogue
later does not rewrite history.

**Estimated spend is not the remaining credit.** Some providers expose a balance
endpoint and the report reads it directly — see § Credit remaining below. For the
others (OpenAI, Anthropic with an ordinary API key, most gateways) there is no
such endpoint at all, so their spend stays an estimate.

## Credit remaining (balance)

`GET /api/usage/balance` asks the providers that actually have an endpoint, using
the key the proxy already holds:

| Provider | Endpoint | What it returns |
|---|---|---|
| OpenRouter | `/api/v1/credits` + `/api/v1/key` | account credits purchased vs used; key usage and optional key limit |
| DeepSeek | `/user/balance` | balance per currency (CNY) |
| OpenAI, Anthropic (API key), others | — | none: listed as "no balance endpoint" |

- These are **metadata calls: free**, not inference. They are cached for
  `BALANCE_TTL_MS` (15 min) and only re-checked when you press **↻ ตรวจยอด** (or
  the cache expires); saving a provider clears the cache.
- The key never leaves the harness — the response contains the label and the
  numbers, never the credential.
- **Currencies are never added together.** OpenRouter reports USD, DeepSeek CNY;
  each row shows its own symbol. The budget below is USD only, because that is
  what the price catalogue produces.
- A provider that is not configured with a recognisable host (judged by `baseUrl`:
  `openrouter.ai`, `deepseek.com`) is treated as unsupported rather than guessed.
- OpenRouter's account credits include usage from *any* client on that account, so
  "remaining" can drop faster than the harness's own spend. The per-key numbers
  (`used`, `limit`) come from `/api/v1/key`.

## Budget

Two USD ceilings, stored in `/data/usage-budget.json` (0600) and editable in the
report (**งบการใช้จ่าย**):

| Field | Meaning |
|---|---|
| `dailyUsd` | ceiling for today (in `USAGE_TZ`) |
| `monthlyUsd` | ceiling for the current calendar month |

- A bar per ceiling, warn at **80 %**, red at **100 %**; the report shows a banner
  at the top when either is at or over its limit.
- The worse of the two wins, so a daily overrun is not hidden by a healthy month.
- **Only priced spend counts.** A model with no price is excluded (and listed
  under "ยังไม่มีราคา"), so a budget can never look unused because prices are
  missing. If most of your traffic is unpriced, fix prices first.
- Blank or `0` = no limit.

## Catalogue

Default source: `https://openrouter.ai/api/v1/models` — a public list with prices
for hundreds of models across vendors, which is the practical base price for a
multi-provider setup. It is cached at `/data/pricing.json` and refreshed when it is
older than `PRICING_TTL_MS` (24 h) at boot, or when you press **↻ ราคา** in the
report.

The same resolved price is also written into each container's `models.json` as
pi's `cost` block, so pi's own footer/session cost agrees with the report.

## Report

`GET /api/usage?days=30` returns:

- `totals`: today / last 7 / last 30 / all time (requests, errors, tokens per
  counter, estimated USD, and how many calls had no price);
- `days[]`: one bucket per calendar day in `USAGE_TZ` (`Asia/Bangkok` by default),
  zero-filled so the chart has a continuous axis;
- `byModel[]`, `byTarget[]`: same counters grouped by model (provider + model) and
  by container;
- `unpriced[]`: models whose calls could not be priced;
- `pricing`, `storage`: catalogue age and log file status.

The UI (**▤** in the sidebar) shows the cards, a per-day bar chart (USD when any
price is known, otherwise tokens), the two tables, and a **CSV** export of the
daily rows.

## Storage and privacy

```ini
USAGE_FILE=/data/usage.jsonl          # 0600, append-only, on the harness-data volume
USAGE_RETENTION_DAYS=180
USAGE_MAX_BYTES=52428800             # 50 MB
USAGE_TZ=Asia/Bangkok
```

- One JSON line per call: timestamp, day, target, provider, model, mode, status,
  duration, counters, `usd`, `pricing` source, `usageKnown`.
- **No prompt text, no completion text, no API key, no header.** The log is
  metadata; it is not a transcript.
- Pruning runs at boot: first by age, then oldest-first until the file fits the
  size cap, rewritten atomically.
- If the file is not writable, chat keeps working; the UI shows a red banner and
  the proxy logs the failure once.

## What is not counted

| Case | Effect |
|---|---|
| A key used **outside** the harness | invisible — only proxied calls are counted |
| Provider that returns no `usage` | entry has `usageKnown:false`, counters are 0, never shown as "free" |
| Request aborted mid-stream by the client | usually no `usage` frame arrives, so no reliable entry |
| pi auto-retry | each attempt is its own request → counted separately (which is what you are billed for) |
| Upstream errors (4xx/5xx) | counted as `errors` with whatever usage was returned (usually none) |

## Troubleshooting

| Symptom | Check |
|---|---|
| Everything shows 0 tokens | the provider is not returning `usage`: is `AI_STREAM_USAGE` enabled? does it support `stream_options`? |
| USD is "—" | no price in the catalogue — press **↻ ราคา**, or set `cost` on the model |
| Numbers stop after a restart | `/data` must be a writable volume (the report banner says so) |
| "today" starts at the wrong hour | set `USAGE_TZ` |
| Report empty but chats happen | are the calls going through `/api/ai/…`? a key used directly by another tool is not visible |
| Balance row shows an error | the provider rejected the key (`upstream 401`) or the account has no credits endpoint on that host |
| DeepSeek shows `¥` | correct: DeepSeek bills in CNY, and it is never added to the USD totals |
| Budget never fires | check the traffic is priced — unpriced calls do not count against a budget |
