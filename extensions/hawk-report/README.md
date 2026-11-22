# Hawk integration

The only command is **`/hawk`**. With no arguments (or unclassified text), it asks what to do, then guides you through content, title/date and confirmation. All manual content uploads are confirmed before authentication/network writes. Cancelling any prompt stops the operation.

## Agent-callable Hawk tool

The extension also registers a model-only **`hawk` tool**. You can ask the assistant naturally, e.g. “Upload index.html to Hawk”, and it calls:

```json
{"action":"file","path":"index.html"}
```

Supported actions: `note`, `journal`, `task`, `file`, `notepad`, `report`, `check`, `status`, `api`. Optional fields: `content`, `path`, `title`, `date`, `time`. For text destinations, provide inline content OR a text-file path, not both. `status` is local-only; `check` authenticates and reads remote report metadata (default today). Neither needs upload confirmation; every manual write, including reports, requires approval unless `/perms` grants `hawk`. Missing UI, denial, dismissal and cancellation block authentication and posting.

Both `/hawk` and the tool call `sendHawk()` in `manual.mjs`: the same validation, host-file handling, approval, authentication and posting flow. The tool waits for completion and returns structured status/IDs/metadata, never passwords or tokens. It emits progress updates while running. Errors do not cause automatic retries. Model instructions explicitly prefer the tool over shell scripts or recreated API logic.

The automatic daily report path retains the user's standing authorization and does not prompt each morning. Manual report requests do prompt. The `hawk` tool is always on: before every agent turn the extension re-activates it if a `/tools` selection (or another extension) left it out. Reload Pi to expose newly registered tools to the model.

## Direct routes

```text
/hawk
/hawk note "An idea worth keeping" --title "Idea"
/hawk journal "What happened today" --date today --title "Daily log"
/hawk task "Review the PR" --date tomorrow
/hawk task "Review the PR" --date 2026-11-17 --time 09:30
/hawk file "/absolute/path/document.pdf"
/hawk notepad "Quick scratch notes" --title "Scratchpad"
/hawk journal --file "report.md" --date yesterday --title "Work report"
/hawk report today
/hawk report yesterday
/hawk check today
/hawk check yesterday
/hawk status
/hawk help
/hawk api help
/hawk api notes.list limit=3
/hawk api notes.get id=<note-id>
/hawk api search q="#work deploy" kind=notes
/hawk api files.get id=<file-id> --file ~/Downloads/copy.pdf
/hawk api notes.trash nid=<note-id>
/hawk api files.public id=<file-id> --body '{"isPublic":true}'
```

Arguments are parsed locally (compatible with Pi 1.5.2; no Pi argument-parser export required). Single/double quotes group text or paths containing spaces; backslashes escape characters outside single quotes. Empty quoted arguments are preserved. Unclosed quotes or a trailing escape show a warning before any posting flow. Parsing does not execute shell commands or expand variables. Use `--` before literal text beginning with `--`.

Dates accept `today`, `yesterday`, `tomorrow`, or `YYYY-MM-DD`. Future dates are valid for tasks and dated notes, but not generated reports.

Routes:
- `note`: private standalone note, with no Journal date.
- `journal`: private Journal note tied to a date (default today).
- `task` (alias `tasks`): add daily tasks without replacing existing tasks; multiline content becomes one task per line. Optional `--time HH:MM` applies to each new task.
- `file` (alias `files`): raw file upload to Hawk's private file storage, up to 100 MB. Requires the Hawk deployment's file storage to be configured.
- `notepad`: undated private note, so it lists under Notepad instead of a Journal day. `--date` does not apply; use `journal` for a dated note.
- `report`: optional integration with the report extension; generate/cache and post a daily report. One active private journal report per local user per day, initially id `pi-report-<username>-<YYYY-MM-DD>`, titled `<username> - dd.mm.yy` (the macOS login name, e.g. `pedronetto - 16.11.26`). Manual posts generate/cache and update the active note (Hawk keeps note history). If the current report is trashed, an approved manual publish creates a fresh `…-replacement-<uuid>` note and leaves the trashed original untouched. Subsequent manual publishes and the final automatic report discover and reuse the active replacement through Hawk's index; successful publication state also records its ID. If all replacements are trashed, only an explicit manual publish can create another. Automatic posting never recreates or restores a trashed report on its own; it returns `trashed` without writing. Today's snapshot and the final report share the active note. The automatic daily job posts yesterday once and skips days already published.
- `check`: read-only remote report diagnostic, default today. Checks current per-user ID, legacy ID, remotely indexed replacement IDs, and IDs recorded in local publication state. Reports existence, title, date, trashed state, body byte count and whether listing metadata is consistent. Returns no report body or credentials; never generates, uploads, restores, or changes local publication state. Results are displayed persistently in chat. Failures identify the stage (date validation, local publication state, Keychain credential lookup, Hawk login, notes index lookup, or report note lookup) with a safe HTTP status, Keychain exit code, network code, cancellation/timeout or response-format explanation. Raw error messages, command output, response bodies, credentials and stacks are never included in diagnostic errors. `visible` means the note and listing metadata are live and correctly dated; it cannot confirm browser rendering. Use after restarting Pi when helper modules have changed, or ask the assistant to call `hawk` with `action: "check"`.
- `status`: yesterday's **local** automatic report publication state (or a busy indication); this is not remote verification.

Text routes support `--file path` to read Markdown/text from a host file instead of inline text. Paths resolve on the host relative to Pi's working directory; `~/` is supported. Notes/tasks are limited to 50 KB per request, and task batches to 100 entries. New manual posts create new entries; they are not edit/sync commands. Manual posts are not automatically retried, because an interrupted response may still have saved successfully.

## Full API access (`api`)

`api.mjs` catalogs every endpoint in Hawk's `docs/api.md` (except the retired `/api/day/notes`, which always returns 410) as named operations: `auth.*`, `notes.*`, `tasks.list`, `reports.get`, `search`, `day.*`, `files.*`, `public.*`, `shared.*`, `preferences.*`, `pomodoro.*`, `admin.*`. `/hawk api help` lists them with their parameters; the guided `/hawk` menu has an *Hawk API operation (advanced)* entry.

Tool form: `{"action":"api","operation":"notes.list","params":{"limit":3}}`. `params` holds path and query parameters; `body` is the JSON request body for operations marked `+body`. Parameters are validated (unknown/missing keys, `YYYY-MM-DD` dates) before any authentication.

- Reads run without confirmation. The read API (`notes.list`, `notes.get`, `tasks.list`, `reports.get`, `search`) uses a read-scope token; other endpoints use a full token. Public/shared endpoints send no token.
- Writes require UI confirmation showing method, URL and body; destructive calls (`notes.delete`, `notes.empty-trash`, `day.set`, `files.delete`, `files.delete-many`, `admin.import`) get a ⚠ confirmation. No UI fails closed.
- Session permissions: `/perms hawk` (or `--perms-allow=hawk`) skips write confirmations for the session, for manual posts too; `hawk:writes` covers posts, uploads, reports, non-destructive API writes and saving responses, `hawk:destructive` covers the ⚠ calls. Grants are in memory only and also lift the no-UI block.
- `path`: for `files.upload` the host file to upload (raw bytes, up to 100 MB); for `admin.import` an optional JSON file; otherwise a new host file the response is saved to (never overwrites; confirmed).
- Tokens are cached in memory per scope for the session; a 401 drops the cache and retries once. `auth.login` and `auth.verify-password` use the Keychain password and never return tokens.
- HTTP errors are returned as structured results (`http_error`, status, server `error`; 409 includes the current server state). Write results are never retried automatically. JSON responses over 50 KB are truncated; binary responses return metadata unless saved with `path`.

## Automatic daily reports

Automatic posting remains enabled by default until the user asks to disable it. There is **no separate automation command**. First interactive startup each day, or a new message after midnight, requests yesterday's report from the separate report generator and posts a private Journal note. No multi-day automatic backfill, cron or detached daemon.

Generation is independently implemented in `../report/`; it sends session text only to the configured model provider. This Hawk integration sends only the resulting report (or the explicitly selected manual content/file) to Hawk. `/report` remains a separate prompt template for reports in chat.

## Security and persistence

- Origin: https://hawk.pnetto.store . Password: macOS Keychain service `pi-hawk-password`, account = macOS username. Password/token stay in memory, never in model prompts or logs.
- Posting state/locks/settings: `~/.pi/agent/hawk-reports/`. Generator-owned cache: `~/.pi/agent/reports/`.
- Report writes use a per-day local lock and revision checks (`baseRev: 0` on creation, current revision on updates). Replacement discovery avoids creating another note on a later explicit publish after a lost response. No operation restores or edits a note already known to be trashed; automatic posting cannot create replacement notes.
- Private notes, notepad notes and journal entries explicitly use `isPublic: false` in the notes collection. Tasks use the authenticated daily-log endpoint. File uploads are not marked public or inline.
- Failed automatic reports retry on a later startup/message (ten-minute in-session cooldown). Empty completed days are skipped. Generic manual posts do not use automatic retry.
- Host execution outside Gondolin. Pi must stay open; shutdown/reload cancels work. Print/JSON/RPC startup does not launch automation.
- Existing `settings.json` with `automatic: false` remains respected; changing automation is a local configuration change, not a slash command.

API contracts verified against:
- https://github.com/pnettto/hawk/blob/main/server/routeHandlers/notes.ts
- https://github.com/pnettto/hawk/blob/main/server/routeHandlers/app.ts
- https://github.com/pnettto/hawk/blob/main/server/routeHandlers/files.ts
- https://github.com/pnettto/hawk/blob/main/docs/api.md

After helper-module changes, restart Pi fully: `/reload` may retain cached `.mjs` helpers.

```sh
node --test ~/.pi/agent/extensions/hawk-report/*.test.mjs
```

Tests use mocked HTTP and temporary files. They do not upload live notes/tasks/files.
