# Report generation (no Hawk dependency)

This extension reads local Pi sessions, requests a report from the selected model, and caches the result in `~/.pi/agent/reports/`. It does not retrieve credentials, log into Hawk or upload notes. No automatic task starts when this extension is used alone.

- `/report`, `/report week`, `/report yesterday`: the existing independent prompt template, generating a report in chat.
- `/report-generate [today|yesterday|YYYY-MM-DD]`: background-generate a daily report, cache it locally and display it in chat. Default: today. No uploads.

The report generator exports `generateReport()` for optional integrations. Hawk's separate extension can call it when explicitly posting a report or running its daily automation. The Hawk extension must be enabled for uploads, and the report extension must be enabled for this integration. Either extension can load alone.

Cache files are private JSON with report content and metadata. Only completed days are cached (including empty days); today's snapshot is regenerated on every request so it reflects the day so far.

To keep the prompt small, the collector sends compact `HH:MM u|a: text` lines grouped by working directory: every user message (clipped to 300 chars) and only the final assistant reply of each turn (clipped to 400 chars), with code blocks replaced by `[code]`. Output is capped at 32k tokens. Failures show the underlying error in a warning; the footer shows `Report: collecting/preparing <day>` while running. Note: `/reload` does not refresh `core.mjs` (Node ESM cache) — restart Pi after editing it.

User/assistant session texts go to the configured model provider (normal provider usage may apply), never to Hawk from this extension. Tool-call arguments/results are excluded. Transcript instructions are treated as untrusted data, with model instructions to exclude secrets and recap-only activity. Closing/reloading Pi cancels outstanding command-driven generation; lock files prevent duplicate concurrent generation.
