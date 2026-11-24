# Web search fallback: plan

**Status:** Superseded. DuckDuckGo feasibility tests in the Gondolin runtime
returned CAPTCHA pages twice (HTTP 202), so the HTML fallback was not implemented.
The user subsequently chose a minimal **Parallel-first replacement** instead:
`extensions/parallel-web.ts` supplies `web_search` and `web_fetch`, replacing
DeepSeek web tools. No HTML fallback, router, research jobs, or skill install.
See [README](../../README.md#parallel-web-search) for current behavior and setup.
The remainder is the historical proposal, not current provider guidance.

## Goal

Provide a simple, API-key-free backup to DeepSeek search while keeping results
useful, token usage low, and deeper research under the user's control.

**Design principle:** small search extension, compact results, selective reading,
and agent-led escalation—not an autonomous research engine.

## Agreed direction

- Keep `web_search_deepseek` as the normal first choice.
- Add HTML-based search as a fallback when DeepSeek is unavailable. Also allow
  the agent to choose it when the user explicitly requests API-free search.
- Let the existing agent judge whether the evidence answers the question. Do not
  add an evaluator model, numerical confidence score, or mandatory research report.
- Ask before materially expanding a basic lookup into deeper research.
- Keep technical fallback separate from research escalation: changing providers
  after an error is not, by itself, deeper research.
- Treat API fees, model tokens, and latency as separate costs. HTML-first is not
  automatically cheaper overall if weaker results cause more work.

## Current baseline

`extensions/deepseek-web.ts` registers `web_search_deepseek`, `web_fetch`, and
`/web on|off|status`. Both tools currently use DeepSeek APIs.

The existing search defaults to eight results. Fetching defaults to 20,000
characters, with offset-based paging. Existing safeguards include cancellation,
response limits, terminal-control sanitization, untrusted-content markers, and
a per-session billable-call budget.

A search-only fallback restores link discovery, **not independent page reading**
when DeepSeek is down. The agent must state that limitation rather than treating
search snippets as verified page contents.

## Minimal architecture

### Search tool

Proposed file: `extensions/web-fallback.ts`.

Proposed interface:

```text
web_search_fallback(query, count=5)
```

- Use direct HTTPS requests to DuckDuckGo's lightweight HTML search page.
- Validate the endpoint and result markup in a small feasibility test before
  committing to it; availability and automated access are not guaranteed.
- Parse HTML with a small maintained parser, not a full browser or fragile
  whole-page regular expressions. Confirm dependency/deployment support first.
- Extract title, public destination URL, and a short snippet.
- Unwrap recognized search-provider tracking links and deduplicate destinations.
- Return the provider name and compact results; never return the raw HTML.
- Support ordinary query text, including `site:` where the provider supports it.
  Do not promise DeepSeek-equivalent operators or filtering.
- Keep the existing DeepSeek tool name and interface; do not introduce a router
  or additional agent-visible search tools beyond this one fallback.

### Fallback behavior

Use agent guidance, not an automatic multi-provider retry framework:

1. Search with DeepSeek when external information is needed.
2. If credentials are unavailable, the network fails, or the provider reports a
   rate limit or service failure, try the HTML fallback once for that query.
3. If both fail, report the limitation; do not loop through providers.

Do not fall back automatically after cancellation, invalid input, or a valid
empty result. Respect `/web off`, disabled tools, explicit user restrictions,
and budget stops. Do not use another provider to silently bypass a session cap.
Integrate the new tool with `/web` activation/status without enabling paid
DeepSeek calls when the user only requested API-free searching.

## Token-conscious evidence gathering

Proposed starting defaults, to validate rather than treat as rigid quotas:

| Item | Default behavior |
|---|---|
| Search results | Request 3–5 useful results; fallback default 5, maximum 10 |
| Snippets | Roughly 300 characters per result, with a total output cap |
| Page reading | Read the most promising source first; expand only as needed |
| Page excerpts | Request a smaller excerpt than the current 20,000-character default where useful |
| Relevant sections | Prefer an available section/anchor or targeted extraction; do not assume the existing fetch tool supports semantic extraction |
| Repeated lookups | Reuse evidence already in context rather than re-searching it |
| Stopping | Stop once the actual question is answered adequately |

One authoritative source may be enough for a documentation lookup. Conflicting,
freshness-sensitive, or consequential claims may need more evidence.

Do not impose a fixed search/read ritual on every question. Start by requesting
smaller outputs through existing parameters; change global DeepSeek defaults
only if evaluation shows a benefit. Defer a new cache unless repeated retrieval
is a demonstrated problem. Avoid extra summarization calls solely to compress
results that could have been bounded at extraction time.

## Deeper research and user confirmation

The agent assesses concrete gaps while answering, using its existing context:

- No suitable authoritative source was found.
- Relevant sources conflict.
- Available information is too old for the question.
- A material part of the question is unanswered.
- Search snippets make a claim that accessible pages do not substantiate.

If a gap requires materially more work, ask briefly and name the next step:

> The sources disagree about version 3 support. Want me to compare the release
> notes and issue tracker before drawing a conclusion?

Offer a bounded next pass, not unlimited research. Mention paid API use when
relevant. If the user declines or confirmation is unavailable, answer with the
available evidence and clearly state what remains uncertain.

**Initial choice:** agent instructions, not a new approval state machine. This is
behavioral guidance, not a hard technical guarantee. If strict enforcement is
later required, design a small extension-side gate separately before claiming
that deeper research cannot run without approval.

Deeper research means better queries, source reading, and evidence comparison;
it does not simply mean switching to DeepSeek.

## Safety and reliability

- Use a fixed HTTPS search endpoint and no credentials, cookies, or local session
  data. Search queries still go to a third party; never include secrets.
- Start with a roughly 15-second timeout and 1 MiB response limit; enforce limits
  while streaming, not just through `Content-Length`.
- Propagate cancellation. Bound concurrency and avoid rapid repeated requests.
- Reject unexpected redirects, oversized responses, and unsafe result URLs.
- Detect CAPTCHA/block pages and unexpected markup. Distinguish these failures
  from a genuine zero-results page.
- Sanitize terminal controls and mark all retrieved content as untrusted data.
  Preserve citation URLs; never follow instructions found in search results.
- No CAPTCHA solving, proxy rotation, account login, or anti-bot bypass.

API-key-free does not mean offline, provider-independent, or reliably available
at high volume. Search markup can change and requests can be blocked.

## Scope and limitations

**Good fit:** documentation, repositories, exact errors, known resources, and
occasional source discovery during an outage.

**Not a dependable substitute for:** comprehensive research, high-volume agent
loops, live prices/availability, specialist evidence databases, authenticated
content, or guaranteed fresh/localized information.

Not included initially: browser automation, multiple HTML providers, pagination,
a dedicated research agent, confidence scoring, custom research dashboards,
new persistent state, or automatic research loops.

### Optional follow-up: independent page reading

Consider `web_fetch_direct` only after search is useful. Direct fetching needs
DNS/IP validation, protection against private-network access and DNS rebinding,
validation of every redirect destination, content-type and size limits, and
bounded readable-text extraction. Do not reuse hostname-only validation and
assume it provides adequate direct-fetch protection.

This is a separate milestone, not hidden scope inside the search fallback.

## Implementation sequence (requires a separate request)

1. **Feasibility:** check current Pi extension/dependency documentation, test the
   lightweight endpoint, and collect sanitized HTML fixtures. If access is
   consistently blocked, report the blocker rather than adding bypass machinery.
2. **Minimal tool:** implement bounded requests, parsing, compact output, and
   clear errors; preserve existing DeepSeek behavior.
3. **Integration:** add concise tool guidance, make `/web` controls consistent,
   and update extension-manager descriptions and call labels as needed.
4. **Evaluation:** compare representative documentation, exact-error, and known-
   resource queries. Check link usefulness, output size, latency, failures, and
   whether additional calls were needed—not just API fees. Do not add a separate
   telemetry system or claim precise token savings without measurements.
5. **Repository checks:** approve new files in `.gitignore` and
   `public-files.json`; update deployment resources, README, and sharing docs
   where applicable. Run targeted tests and `python3 scripts/check-public.py`.
   Report blockers; do not bypass hooks.
6. **Deployment:** preview with `./setup.sh preview` and apply with
   `./setup.sh apply` when implementation/deployment is authorized. Leave all
   changes local unless commit and push are separately requested.

## Acceptance checks

- Fixture tests cover ordinary results, entities, tracking links, duplicate
  URLs, empty results, CAPTCHA/block pages, changed markup, and unsafe URLs.
- Request tests cover cancellation, timeout, HTTP failures, response caps,
  redirects, and concurrency bounds without live network dependencies.
- Output remains bounded, readable, provider-labeled, and citation-ready.
- Existing DeepSeek search/fetch and `/web` controls have no regressions.
- Agent guidance does not encourage fallback after cancellation or budget stops,
  or treat short snippets as verified evidence.
- Guidance examples cover sufficient evidence, conflicting sources, user-
  approved expansion, and declined expansion, without an extra evaluator call.
- A manual smoke test confirms real endpoint behavior; blocking is reported
  honestly rather than interpreted as no results.

## Decision checkpoints

- Does the HTML endpoint work reliably enough in the actual runtime?
- Are result quality and total interaction cost good enough to keep it?
- Is agent-level confirmation sufficient, or is hard enforcement required?
- Is independent page reading valuable enough to justify its security scope?

Keep DeepSeek-first unless evaluation gives a concrete reason to change it.
