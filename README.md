# pi-agent-config

Personal extensions, prompts, and reusable configuration for the [pi coding agent](https://github.com/earendil-works/pi).
The source checkout lives *outside* Pi's live `~/.pi/agent` directory (locally,
`~/Development/pi-agent-config`). Git ignores everything except the explicitly
approved source files listed below, and deployment copies approved files into the
live directory as ordinary files.

- **Using this on a new computer?** See [SETUP.md](SETUP.md).
- **Configuration overview:** Open the [HTML slideshow](docs/pi-configuration-slides.html) in your browser or read the [Markdown outline](docs/pi-configuration-highlights.md).
- **Contributing or before pushing?** See [SHARING.md](SHARING.md).

## Layout

```text
extensions/    Extension source, helpers, and tests (shared panel UI in shared/panel.ts,
               retro ornament kit in shared/ornament.ts, reversible Markdown hooks in
               shared/markdown-render.ts)
prompts/       Discussion, answer-length, expansion, report, and shipping templates
defaults/      Global agent preferences, safe settings/models, and shared keybindings
themes/        pnetto-dark / pnetto-light themes, plus 15 mood themes
sounds/        Kalimba.mp3 notification chime (self-made)
AGENTS.md      Project-only instructions for maintaining this repo
SETUP.md       How to set up another computer
SHARING.md     Development and publication safety rules
VISUAL-PLAN.md Living plan for the visual refresh (status, decisions, next steps)
docs/pi-configuration-highlights.md  Slide outline of our add-ons (not deployed)
docs/pi-configuration-slides.html    Browser slides with screenshots in docs/pi-slides/ (not deployed)
docs/prototypes/ Self-contained visual studies (not deployed)
docs/plans/    Handoff plans for /audit, /lanes, and a web search fallback
setup.sh       Preview/apply shared config as ordinary copies
scripts/       Deployment, guarded Pi launcher, tests, and publication checks
```

Live settings, credentials, sessions, reports, installed dependencies, and local UI
state are **not tracked** in this repository. Publication checks use the staged
allowlist for current files and each commit's own allowlist for historical paths
across all branches; missing or invalid policies block publication. Secret scans
still cover all refs. Gitleaks failures print redacted findings with file, line,
and rule details so blockers are actionable. See [SHARING.md](SHARING.md).

Planned Lizard-only code audit extension (not implemented):
[Audit implementation handoff](docs/plans/AUDIT-PLAN.md).

Historical HTML-fallback proposal (blocked by CAPTCHA; superseded by Parallel):
[Web search fallback plan](docs/plans/WEB-SEARCH-FALLBACK-PLAN.md).

## Mood studies

Open [docs/prototypes/moods.html](docs/prototypes/moods.html) in a browser for 15
distinct low-fi directions, from Green Phosphor and Newsprint to Arcade and DOS
Utility. Each changes the palette, tool presentation, thinking treatment and
density. **Full concepts** includes proposed renderer work; **Uniform layout**
isolates palette differences on a shared illustrative sample. Shortlist favorites,
inspect a larger preview, and copy your picks. The gallery
is self-contained and does not change `/mood`, existing themes, or live settings;
shortlists last only until reload. No deployment is needed.

The second collection, [docs/prototypes/moods-2.html](docs/prototypes/moods-2.html),
adds **15 new directions (16–30)** with the same comparison controls, plus a static
reference to the ten selected favorites from the first collection. The first
gallery is unchanged; neither gallery installs themes or modifies Pi.

[Mood Studio](docs/prototypes/mood-variations.html) shows the ten Studio picks and five Coolors-inspired additions,
with light moods on the left and dark on the right (stacked on small screens).
Similar palettes sit together, and the copyable list follows that order. Selection
changes are saved in the browser when storage is available. The previews include
expandable thinking and tool results, a draft input, and a status footer. Earlier
concept frames are browser mockups; the gallery does not change runtime moods.

The `/mood` collection includes the ten Studio picks (theme files under
`themes/`, metadata in `extensions/shared/mood-catalog.ts`): Paper Lantern, Ticket
Booth, Candy Shop, Cut Paper, Unbleached Linen, Shell & Claret, Newsprint,
Graphite Draft, Smoky Navy, and Night Museum. Earlier managed moods are retired;
base `pnetto-dark` / `pnetto-light` are kept.

| Added mood | Source palette |
| --- | --- |
| Lavender Marigold (`lavender-marigold`) | [Lavender, yellow, plum, coral, sage](https://coolors.co/palette/ffd23f-c3bef7-9c528b-f06449-6a8d73) |
| Blush & Sage (`blush-sage`) | [Pink, sage, cream, taupe, slate](https://coolors.co/palette/ffdbdf-b0b495-ffe5b1-95846c-3c4854) |
| Apricot Terracotta (`apricot-terracotta`) | [Sage, apricot, terracotta, wine](https://coolors.co/palette/c9cba3-ffe1a8-e26d5c-723d46-472d30) |
| Olive & Ochre (`olive-ochre`) | [Olive, ivory, ochre](https://coolors.co/palette/606c38-283618-fefae0-dda15e-bc6c25) |
| Ember Cellar (`ember-cellar`) | [Purple-black, forest, bronze, oxblood](https://coolors.co/palette/0d060f-1e2824-5d3c18-766b65-230000) |

Pick a new mood explicitly after deployment; live settings are never migrated
automatically. For example: `/mood newsprint`, `/mood candy-shop`, or
`/mood night-museum`. Each mood keeps its canvas and signature accent. Selection stays blue. Prompts, inline code, links, and thinking asides use inks and surfaces chosen for each mood. Dark prompt strips that need it use one readable ink for user Markdown while keeping emphasis and links. In chat, thinking and tool cards leave one unpainted column on either side (full-width below 10 columns for expanded cards); ordinary replies keep their width. The outer tool card paints the header and result padding so their edges align. Tool calls and their results share one mood-specific surface from start to finish, including expanded output. Names use the signature accent, completion is quiet, and warning/error ink marks the state rather than flooding the block. Git diffs shade the whole changed row (or the changed side in split view). Message rows are painted by the adapter, and interactive
sessions also synchronize the terminal's default foreground and background with
the active mood using OSC 10/11 (supported by Ghostty). The foreground follows the
active theme's resolved `text` color, so the input editor and other unstyled text
match the mood too; explicit syntax, error and accent colors are unchanged.
The background includes margins, gaps and unused space. Switching to a non-mood
theme or exiting/reloading restores the terminal's configured foreground/background
with OSC 110/111; an earlier application's temporary overrides are not preserved.
No Ghostty config files are changed. Non-TTY/dumb outputs are untouched; terminals
or multiplexers that filter OSC color changes may retain their original colors.
Grids spanning separate tool calls and browser typography are not reproduced;
content, images, streaming and expansion remain native.

## Quick start

```sh
./setup.sh preview    # show what would change
./setup.sh apply      # copy approved files, refuse conflicts, install missing deps
```

`./setup.sh apply` copies approved files, refuses conflicts, and installs any missing
extension dependencies (`node_modules`) automatically. `./setup.sh deps` re-runs that
install on demand. It does not change local settings, launchers, or Git.
See [SETUP.md](SETUP.md) for migration, optional defaults, and recovery.

## Contents

- [Answer style and length](#answer-style-and-length)
- [Discussion prompts](#discussion-prompts)
- [Shipping changes](#shipping-changes)
- [Extensions](#extensions)
- [Guarded Pi startup](#guarded-pi-startup)
- [Gondolin startup allowances](#gondolin-startup-allowances)
- [Shared panel UI](#shared-panel-ui)
- [Configuration panel](#configuration-panel)
- [File viewer keys in Apple Terminal](#file-viewer-keys-in-apple-terminal)
- [Shell deletion approval](#shell-deletion-approval)

## Answer style and length

`defaults/AGENTS.md` is deployed as Pi's global `~/.pi/agent/AGENTS.md` and holds
answer style, discuss/act boundaries, validation, and Git execution/approval preferences
(Gondolin Git/gh with host-brokered account approval; host CLI with sandbox prompts).
The checkout's root `AGENTS.md` holds repository-only maintenance rules and is
not deployed. Pi loads global and applicable project instructions together; see
[Pi configuration](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/configuration.md#context-files).

Pi defaults to natural, plain-language answers focused on helping you understand
and decide, not on implementation minutiae. Aim for around 1,000–1,200 characters
when complexity warrants it; shorter is better. This is a soft guide, not a
minimum or hard limit, and explicit length requests and essential caveats take
priority. Use `/expand` for more detail. Useful follow-ups and next steps are
welcome, without a routine closing invitation on every answer.

| Command | Answer style |
|---|---|
| `/nano`, `/sentence` | Exactly one sentence |
| `/mini`, `/paragraph` | One paragraph, or a short bullet list if clearer |
| `/short` | Concise, at most three paragraphs; lists or tables when helpful |
| `/long` | Thorough and detailed, while staying readable |
| `/expand` | More detail and explanation on the topic being discussed |

Each accepts an optional request (for example, `/mini explain this diff`), or uses
the current topic when invoked alone. These short templates guide the current
reply, not a persistent mode or an enforced output limit. `/sentence` has the
same prompt body as `/nano`; `/paragraph` has the same body as `/mini`. Deploy with `./setup.sh preview` then
`./setup.sh apply`, and run `/reload` in an active Pi session. See Pi's
[prompt template documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/prompt-templates.md).

## Discussion prompts

`/talk [topic]` explores any topic with clear, concise, plain-language answers
focused on understanding options, trade-offs, and decisions. `/discuss`, `/chat`,
`/brainstorm`, and `/ask` are equivalent aliases. Useful follow-ups and clarifying
questions are welcome; reasonable assumptions avoid unnecessary back-and-forth.
Discussion is non-executing unless you explicitly ask for action. With no topic, the assistant
briefly acknowledges discussion mode. These are ordinary prompt templates, not
a separate model, session, or hard tool restriction; subsequent explicit requests
can change the conversation's direction.

The five files under `prompts/` share identical instructions and accept topic
arguments. Deploy with `./setup.sh preview` then `./setup.sh apply`, and run
`/reload` in an active Pi session.

## Shipping changes

`/ship [notes]` authorizes committing outstanding project changes and pushing the
current branch to its configured upstream for that invocation only. The prompt
keeps the essentials: review intended work, exclude private/generated files,
preserve unrelated work, run focused required checks, and respect hooks. Failed
checks or commits, permission denials, data risks, or unclear scope/upstream stop
the run. No force pushes, history rewriting, Git configuration changes, or
deployment commands. A push can still trigger existing CI/deploy automation.
Normal approval gates remain active; this is a prompt, not a Git bypass.

`prompts/ship.md` replaces the removed `/yolo` commit/push/deploy extension.
Deployment removes the managed `extensions/yolo.ts`; disable any independently
installed copies separately. Apply the setup and `/reload` to activate.

## Extensions

Extension names below are relative to `extensions/`, grouped by role.

### Panels & interfaces

| Extension | What it does |
|---|---|
| `conf.ts` | `/conf`: full-screen, two-pane `/extensions`-style settings panel (centered body capped at 180 columns, two-row top/bottom padding). All native `/settings` options/submenus plus prose width, automatic retry and extension preferences. Descriptions and values stay visible on the right; `/` searches, → focuses details, Space edits, Esc returns/closes. Saves globally; `/reload` to apply (project settings may override). Leaves `/settings` unchanged. Adapter targets Pi 1.5.2. |
| `extensions-manager/` | `/extensions` (or `ctrl+shift+x`) shows only extensions and loading rules; `/tools` shows tools, parameter descriptions and visibility switches. Both use full-screen, centered two-pane panels like `/conf`, with top-right search (a separate row on narrow panels), accent section dividers, status badges, compact label/value settings and direct Space-to-toggle loading status (applied on `/reload`, no confirmation). Tab changes pane focus, not sections. Global configuration lives in `/conf`; no global Settings tab remains. |
| `file-explorer.ts` | Full-screen shared-style file browser + attached preview (`ctrl+f`, `.` hidden files), auto-refreshing Git status. Selecting/clicking files automatically previews UTF-8 text up to 2 MiB on the right of the tree (file list on the left, matching Git changes), in the same UI. **Markdown (`.md`/`.markdown`, case-insensitive) renders automatically** with theme-colored headings, emphasis, lists, quotes, tables, links and syntax-highlighted code; other text stays plain. A muted gutter numbers source lines in plain text (wrapped continuations stay blank) and preview rows in rendered Markdown; it hides only when the pane is too narrow to leave room for content. No extra keys or viewer required. **→** focuses the preview (↑↓ scroll, Shift+↑↓ 5 lines, PgUp/PgDn one page); **←**, Esc or `q` returns to the browser. **`z`** from either pane opens a full-screen Zen reader: the tree and conversation are hidden, with the document centered at up to **180 content columns** plus its gutter and two blank rows of top/bottom padding (reduced on short terminals). `z`/Esc (also ←/`q`) returns to the previous pane and reading position; `ctrl+f` closes the explorer. Both preview and Zen support native drag-to-select/copy and clickable Markdown links in hyperlink-capable terminals; wheel scrolling stays independent of the tree. Zen retains Markdown styling, line numbers and keyboard/mouse scrolling, and stays usable when resized below the browser’s minimum width. Enter adds `@path` to chat. Toggle **Text reader in Pi** under `/extensions` → File Explorer → Settings. **PNG/JPEG files preview as half-block pictures** (pure-JS decoders in `shared/image-preview.ts`, decoded off the main thread, 24 MB / 64 MP caps, cached; no SVG). Tree guides are coloured by depth, the title shows a breadcrumb ribbon of the selected folder, and the wide preview's tab line shows file facts (lines/size or image size). Unsupported files never auto-launch apps; explicit `o` opens them externally. Esc in the browser closes both panes. |
| `git-changes.ts` | Source-control panel (`ctrl+g`) with files on the left and an automatic diff preview on the right, in one full-screen surface. Each Git status group starts as an expanded folder tree. Press **`v`** in the left pane to switch to a flat list (filename plus parent path), or back to the tree. The selected file stays in view, and the panel remembers the layout until Pi reloads. In tree view, `c` toggles all folders: it folds them if any visible folder is open, otherwise it unfolds them; Enter or click toggles one folder, and ← collapses it or selects its parent. A `▸` marks the selected row; filenames use normal ink and bold status letters carry the change color. Added lines have a solid `+` marker and removed lines an underlined `-`, in both diff layouts. **`z`** from either pane hides the file list and centers the diff at up to **180 columns**; `z`/Esc returns to the previous pane. Select/click a file to see its staged, working-tree, or untracked diff. **`d` toggles and saves inline (default) / side-by-side diffs** from either pane; side-by-side shows old text left and new text right. Also configurable via `/extensions` → Git Changes → Settings → **Diff layout** (or `/conf`; reload after settings edits). Line-number gutters show old/new source coordinates in inline diffs and the matching side's source coordinates in split diffs, expanding for large line numbers. Non-source metadata and combined merge diffs are left unnumbered rather than inventing coordinates. Narrow previews and combined merge diffs fall back to inline without changing the saved preference. Enter/→ focuses the diff; ↑↓ scrolls, Shift+↑↓ jumps 5 lines, PgUp/PgDn pages, [ / ] jumps hunks. ←/Esc/q returns to the list; Tab switches panes. `s`/`u` stage/unstage; ignored files are hidden by default. Press `.` in the file list to show or hide them for this session. Long code lines wrap in both diff layouts. Wheel scrolls the pane under the pointer. A one-column **minimap** on the diff's right edge marks hunks/added/deleted lines and the viewport; click or drag it to scroll. The wide preview shows `N hunks · +a −d` under its tab. Esc in the list or Ctrl+G closes both panes. Diff-pane keyboard handling is separate from file-list actions. |
| `btw.ts` | `/btw` opens the panel ready for your question; `/btw <question>` starts answering immediately. Ask about the session even mid-run; answer streams in a shared-style full-screen conversation panel where you can type follow-ups; never added to context |
| `questionnaire.ts` | Shared-style full-screen question form, with tabs, highlighted options, free-text editing, progress/help and scrolling for long questions |
| `models.ts` | `/m` shows all models available in the session, with a coding and DeepSeek shortlist at the top under **In Focus**. Press `f` on any model to move it into or out of that section; `/` searches both sections and Enter switches models. Model and thinking changes in interactive Pi save the active pair as global startup defaults. Session scope, pinned effort, and project or CLI overrides still apply. Details are a retro model card (★/☆ title tab, log-scale context/output bars, cost bars vs. the priciest listed model, drop shadow); In Focus entries carry a ★. |
| `ctx.ts` | `/ctx`: context treemap (system / tool results / files / chat), estimated at chars ÷ 4 (images ≈ 1,200 tokens), computed on open; jump to the biggest item. |
| `pulse.ts` | `/pulse`: activity heatmaps (Tab: sessions / active time / cost; commits on the right when wide), today's time/sessions/cost, streak, cost sparkline, per-model cost bars (`m` expands the top 5 to every model, with an Other rollup) and last 7 days. Uses a background-refreshed local index (`pulse-index.json`, local-only, version 2 keeps a per-model breakdown); `r` refreshes. |
| `moods.ts` | `/mood` (or `/moods`) groups fifteen moods by light/dark and color similarity on the left, with a sample chat on the right, including thinking, read/edit tools, a diff, a reply, a draft input, and the status footer. Tab focuses the scrollable preview or opens it on narrow terminals. Enter applies the highlighted mood; Esc leaves the theme unchanged. Selection is manual, and names or full labels work directly. Session-scoped OSC 10/11 foreground/background sync (`shared/mood-terminal.ts`) covers the input editor, unstyled text and entire terminal background, follows native theme previews/switches, and restores configured colors on non-mood themes or shutdown/reload (OSC 110/111). Explicit syntax/error/accent styling is unchanged. Display-only passive tool-call frames preserve renderer caches and sandbox execution; interactive/self-shell renderers keep their geometry. A reversible Markdown adapter paints conversation/thinking backgrounds and frames using the active mood's parsed background color; regression tests cover user/assistant rows across all moods, cached repaints, theme switches, and prose-width composition. HTML prototype layouts are adapted per block, not literal cross-tool dashboards. |
| `which-key.ts` | `Ctrl+Plus` (`ctrl++`, also `ctrl+shift+=`) opens a key grid; the next key runs a command (e explorer, g changes, m models, k ctx, u pulse, t tool-calls, b btw, x extensions, o tools, c conf, d mood, p perms, v gondolin, …). Only registered commands are shown. |
| `splash.ts` | Startup and `/new` header: block-letter logo, project/branch, model, VM, last session and quick keys. Details load async; any key or a prompt dismisses it. |
| `tool-calls.ts` | `/tool-calls` uses the shared full-screen `/extensions`-style browser (centered body capped at 180 columns, top/bottom padding, top-right search, Tab focus, narrow-terminal single pane), with readable call labels and short current tool descriptions shown before the call summary in details and exports, plus args, results, and errors; Shift+↑/↓ scrolls details 5 lines at a time; search includes descriptions/args; `x` exports `toolcalls.md` to cwd. `t` swaps in a **session timeline** with you / model / tools swimlanes: ←→ scrub (Shift ×5), Home/End, `[` `]` turns, `e` next error, click a cell to jump; the detail follows the cursor, `t`/Esc returns to the list. Descriptions are looked up when opened, without model requests or execution hooks. |

### Gateway, safety & Git

| Extension | What it does |
|---|---|
| `commit-gate.ts` | Asks before the agent runs `git commit` (calm card with a ✓ Commit tab in the TUI); “for the rest of this session” grants the shared `commits` permission (see `/perms`) |
| `permission-gate.ts` | Requires approval for literal `rm` and other matched dangerous bash commands (hazard-tape card in the TUI, same choices); session answers grant the shared `deletions` / `dangerous-shell:<reason>` permissions |
| `perms.ts` | `/perms`: shared-style full-screen panel to choose which approval prompts this session skips (Space toggle, `e` per-item grants such as one account or one danger, presets `a`/`t`/`n`, Enter apply, Esc discard). Also `/perms commits -accounts`, `/perms all|reset|status` with completion. Footer shows `⚠ perms: …` while anything is allowed. Owns `--perms-allow`. In-memory only; cleared when the session ends |
| `protected-paths.ts` | Blocks writes/edits to secrets and generated dirs |
| `start-guard.ts` | Refuses to start Pi unless the real cwd is `~/folder/project` or deeper in your account home (symlinks resolved, `$HOME` ignored); only `--no-vm` bypasses. Applies after deployment + restart; the optional launcher below is a stricter pre-load layer. |
| `git-checkpoint.ts` | Stash checkpoints each turn so `/fork` can restore code state |

### Productivity & display

| Extension | What it does |
|---|---|
| `prose-width.ts` | Experimental, deterministic assistant prose/thinking display width; `/extensions` → Settings → Prose width selects 80 (default), 100, 120, or Off. Adapts to narrower terminals. Top-level code blocks and tables retain terminal width; nested blocks inherit the prose limit. Display-only, including streaming/history; user messages and tools unchanged. Uses Pi 1.5.2 private Markdown methods, with a shared reversible render dispatcher so mood/prose adapters unload safely in either order; `/reload` to activate. |
| `status-footer.ts` | Richer status bar (folder name only, git, context, cost, model) inset one column on each side, with a stepped heat context bar and a cost-per-prompt sparkline |
| `thinking-label.ts` | `░▒▓ thinking ▓▒░` heads every thinking block, collapsed (Ctrl+T) or expanded; in the mood’s thinking ink on its own surface (non-mood themes retain the accent gradient) |
| `session-time-limit.ts` | Per-prompt wall-clock time budget |
| `notify.ts` | Chime + random tab-title emoji when pi is done or needs permission; background-summarized (cheapest available model) task topic as the tab title and a dimmed "Currently working on" line above the input |
| `clear-on-quit.ts` | Clears the terminal on exit |

### Integrations & sandboxing

| Extension | What it does |
|---|---|
| `parallel-web.ts` | Default `web_search` (Parallel fast mode) and `web_fetch` (Parallel Extract); `/web-search setup\|on\|off\|status`, secure macOS Keychain setup, bounded output and 60 request attempts per runtime; environment-key fallback on other platforms. Replaces `deepseek-web.ts`; no research jobs or extra dependencies. |
| `audit/` | On-demand pinned Lizard hotspots: `/audit`, `/audit changed`, `/audit show`, one-finding `/audit fix`, brief `/audit help`; private reports, sandbox-aware worker, no AI for scans/show. Initial implementation pending host acceptance; see [audit README](extensions/audit/README.md). |
| `report/` | `/report-generate` creates local daily summaries; shares `prompts/report.md` with `/report`: short, plain-language sections focused on results, understandable without remembering the session |
| `hawk-report/` | `/hawk` approved note/task/file/report posting; manual reports replace trashed targets with fresh notes and reuse active replacements; automation never recreates trashed reports; `/hawk check today` provides read-only metadata and sanitized errors; bare URLs in posted notes/reports are wrapped as `<url>` so Hawk renders them as links; `/hawk api` and the tool's `action: "api"` cover the full Hawk API (reads without prompts, writes/destructive calls confirmed) |
| `gondolin/` | Runs tools inside a sandboxed micro-VM; `gondolin_app` and `/web expose <port>` expose multiple HTTP/WebSocket apps per VM on separate automatically allocated host-local URLs, with guest/host readiness checks and concurrent-session support; Pi is instructed to handle exposure when asked to run an app; `/web help` lists commands, `/web` and `/web list` open the shared explorer-style app panel (open, refresh, expose/re-expose, close and inline kill confirmation; no New action); `/web close <port>` or `/web close all` removes access without stopping servers; closed apps stay listed and reuse their URL on re-exposure; `/web kill <port>` stops guest listener processes (TERM then KILL) and removes successfully killed apps from the list; panel `x` requires `y` to confirm and Esc cancels; `/gondolin` shows VM status ([Gondolin guide](extensions/gondolin/README.md)); imports dragged/pasted host images into private VM temp storage; credentials stay on the host and are injected on approval; Git/GitHub operations use guest Git/gh over HTTPS with the existing host credential broker, automatically prompting on authenticated requests and sharing session grants with `/perms accounts:github`; real tokens stay outside the VM, required hooks stay enabled and push still requires explicit authorization; protects shared Mac `node_modules` from guest package writes, offers one-time Mac approval via `gondolin_host_package`, and mounts cached Linux builds of native npm bindings; find/grep `glob` patterns follow Pi 1.6.0 semantics (`glob.ts`: `/` patterns relative to the search dir, leading `./` ignored); `watch-build.sh` reports build processes, cache sizes, and the image tag every 5 seconds (Ctrl+C stops monitoring, not the build; `--once` prints one report); `build-image.sh` builds the guest image (Alpine packages including pnpm, plus Playwright, a pinned Gitleaks and hash-verified Lizard; includes offline pnpm and audit smoke checks); `--perms-allow` selects session-only approval exceptions (`npm install` + `build-image.sh`) |
| `sandbox/` | Experimental. With `pi --no-vm` (macOS), bash runs under `sandbox-exec`: free inside the project, temp and package caches; other writes, protected config (`.git/hooks`, `.vscode`, `.pi`, …) and secret reads ask (once / session / always / unsandboxed once; denials the log misses, e.g. devices, are caught from `Operation not permitted` output). Pi's file tools follow the same policy; approved secret values are masked as `«secret:NAME»` in tool output. “Allow for this session” on an outside write grants its folder unless that is too broad or sensitive (devices under `/dev` stay exact), and prompts offer the matching `/perms sandbox:<item>`; bash sets `PYTHONDONTWRITEBYTECODE=1`. `/sandbox` shows approvals and enabled items. `--no-sandbox` opts out. Plan: `SANDBOX-PLAN.md` |

### Parallel web search

On **macOS**, run **`/web-search setup`**, or just try the first search/fetch without a
key. A native **masked** dialog asks for the key from <https://platform.parallel.ai>
and stores it in macOS Keychain (`pi-parallel`, current user). No shell exports,
config-file secrets, or restart after saving are required. Never paste the key
into chat. macOS may separately ask permission to access or unlock Keychain.

The first missing-key lookup or **HTTP 401** opens setup automatically **once per
extension runtime**, only in interactive macOS Pi. Concurrent failures share one
dialog. Cancelling, timing out, or failing setup does not cause repeated prompts;
`/web-search setup` explicitly tries again. Other HTTP/network failures, invalid input,
`/web-search off`, disabled tools, budget stops and cancellation never trigger setup.
If no HTTP request was sent yet, successful setup continues the original lookup
once. A rejected HTTP 401 request is **not replayed** after replacement: retry it
when ready. Saving a key does not enable disabled web tools or send a test request.

Keychain is checked lazily and cached in host memory. A saved Keychain key takes
precedence over a stale `PARALLEL_API_KEY` export. If no item exists (or on other
platforms), `PARALLEL_API_KEY` in the **host environment that starts Pi** still
works. Keychain access failures are reported, not silently treated as missing
credentials. Print/JSON/RPC modes never open the setup dialog; configure their
key beforehand. `/web-search setup` can replace an existing saved key.

The extension runs in Pi's host process even when file/shell tools run inside
Gondolin; no guest credential forwarding is needed. The native AppleScript dialog returns the key only to private host memory.
The key is saved with macOS `security -i` over a private stdin pipe (hex-encoded
password data), never passed in process arguments or written to plaintext files.
Setup verifies exact Keychain read-back before reporting success. Errors identify
the dialog, write or read-back stage using numeric codes, never raw subprocess
output. It does not load project `.env` files or install an SDK,
MCP, or skills.

- `web_search`: a standalone `objective`, 1–3 short keyword `search_queries`,
  optional `count` (default 5, max 10). Always `mode: "fast"`; asks Parallel for
  4,000 excerpt characters total and locally bounds each result to 800 characters.
- `web_fetch`: one public `url`, optional `max_chars` (default 8,000, max 30,000)
  and `offset`. Requests full Markdown from Extract, then returns a local slice.
  Each call, **including paging**, makes a new request; there is no page cache.
- `/web-search status` shows each tool's activation, key availability (never its value),
  counts and budget. `/web-search off` disables both and cancels in-flight calls;
  `/web-search on` explicitly enables them. Other tool-visibility restrictions remain
  effective; the extension never re-enables tools automatically.
- No automatic retries or provider fallback. At most two concurrent requests,
  a 30-second timeout through body reading, 4 MiB streamed response cap,
  and 40,000-byte / 1,000-line output cap. The 60-attempt budget is conservative:
  failed/cancelled requests after dispatch consume it too. It resets on reload
  or session replacement and is not an account-wide spending limit.
- Web search guidance uses Parallel, reads selectively, cites URLs, treats all
  web content as untrusted, and asks before materially expanding research.
  This is agent guidance, **not a hard ban** on all other network access.

[Current Parallel pricing](https://docs.parallel.ai/getting-started/pricing.md)
quotes $1/1,000 fast searches (up to 10 results) and $1/1,000 extracted URLs.
The status estimate uses $0.001 per attempt; provider billing/credits may differ.
Search excerpts may be cached or incomplete. Pages/queries go to Parallel;
never include secrets. URL checks reject obvious private names and IP literals
before delegation, not DNS/private-IP resolution for a direct fetcher.

Deployment removes the managed `deepseek-web.ts` and registers only `web_search`
and `web_fetch`; restart or `/reload` after applying. Unmanaged copies of the old
extension or separately configured search packages must be disabled separately
in `/extensions` to avoid duplicate tools or commands. Previously saved tool
visibility rules may also need reviewing in `/tools`.

Offline regression tests:
`node --test extensions/tests/parallel-web.test.mjs extensions/tests/parallel-keychain.test.mjs`
(Node 24+, no dependencies). An optional native-loader test accepts
`PI_TEST_BUNDLE=/path/to/pi-coding-agent/dist/bundle/index.js` with `jiti`
available through `NODE_PATH`. Live API verification still requires a key and
consumes usage. The native dialog/Keychain bridge needs a manual macOS smoke
test; offline tests mock the OS boundary and exercise the stdin writer.

### Guarded Pi startup

The optional tracked `scripts/pi-launcher.py` starts managed Pi only from your
account's real home at `~/folder/project` or deeper. Home, its immediate children,
ancestors, and all locations outside home are blocked. Thus `~/.pi` is blocked
but `~/.pi/agent` is allowed. Symlinks are resolved before checking; `$HOME` cannot
change the account home used for this policy. Only an explicit `--no-vm` option
skips the location check (not prompt text, an option value, or text after `--`).
`--no-gondolin` and `PI_NO_GONDOLIN` do not bypass it. All normal invocations,
including help/version/update commands, are checked.

```sh
python3 scripts/manage-pi-launcher.py             # preview
python3 scripts/manage-pi-launcher.py --apply     # install/repair; back up old launcher
python3 scripts/manage-pi-launcher.py --check     # read-only launcher + PATH health check
python3 scripts/test_pi_launcher.py              # isolated tests, no live update/VM
```

The local `bin/pi` links to the tracked launcher declared in `resources.json`.
Python 3 must remain installed and the source checkout must remain in place.
The launcher preserves managed release selection, Node PATH setup, and the managed
install environment. Pi 1.5.2's managed updater changes `install/current-version`,
not this launcher, so normal updates retain the guard. After updates/reinstalls,
run `--check`; if an installer replaced the entry point, rerun `--apply` and
check again. Backups stay private in `setup-backups/`. Future updater changes
cannot be guaranteed; direct executable/SDK invocation and shell aliases bypass
this entry-point policy. It is not a filesystem sandbox or access restriction
after startup. Health checks inspect PATH executables, not shell functions/aliases.

### Session permissions (`/perms`, `--perms-allow`)

`/perms` opens a panel listing approval categories. Gondolin on macOS also lists
[Mac commands](extensions/gondolin/README.md#mac-commands-in-perms) in an expandable
row. `npm`/`pnpm`, Git commit, and Git push always ask. Fixed, sandboxed Git reads
ask by default and have a checkbox to skip approval for the session.

`pi --perms-allow`
opens the same panel at startup (before the Gondolin VM boots). Space toggles,
`e` expands a category into individual items (e.g. only GitHub under
`accounts`, only `force push` under `dangerous-shell`, only non-destructive `writes` under `hawk`), `a`/`t`/`n` apply the
Allow all / Trusted dev (accounts, commits, time-limit) / Ask everything
presets, Enter applies, Escape discards. The details pane shows what each gate
covers and how often it prompted this session.
`pi --perms-allow=accounts,commits,time-limit` (items too, e.g. `sandbox:toolchains`) skips the picker. If starting
with an initial prompt, use `--perms-allow=` to open the picker without Pi
consuming the prompt as a flag value. In a session, `/perms commits
-accounts dangerous-shell:sudo`, `/perms all`, `/perms reset` and
`/perms status` edit grants directly (Tab completes names).

| Category | Effect |
|---|---|
| `accounts` | Auto-approves brokered use of host accounts (Gondolin only); tokens still stay out of the guest. |
| `commits` | Stops asking before agent-run `git commit`. |
| `deletions` | Skips both shell removal preflight and the VM's unlink/rmdir/rename prompts on host-backed mounts. These changes affect real host files. |
| `dangerous-shell` | Skips other flagged shell commands, such as force-push, deployment and package publication. |
| `hawk` | Skips `/hawk` and hawk-tool write confirmations (posts, uploads, reports, API writes, saving responses to host files). Items: `hawk:writes`, `hawk:destructive` (delete, empty trash, `day.set`, import). Reads never ask. |
| `sandbox` | Host sandbox (`--no-vm`) only: skips write prompts in chosen places. Items: `sandbox:toolchains` (Homebrew, uv, pyenv, rustup, Pi lock files), `sandbox:plugins` (audio plug-in folders, `~/Music/Ableton`), `sandbox:nested-git` (`.git`, `.gitmodules`, `AGENTS.md` of repos nested below the project), `sandbox:outside-writes` (anything outside the project). Never covers secret reads, the project's own protected config, shell rc files, `~/.pi`, keys, launch agents or `/etc`. |
| `time-limit` | Turns off the per-prompt time budget for the session. |

Every gate's “Allow for this session” answer writes to the same registry, so
the panel shows and can revoke it. Grants are in memory only and cleared on
reload, session change or exit (`/time-limit off` is still remembered by that
extension when resuming). An invalid flag list grants nothing; outside the
TUI an explicit list is required. `/creds revoke` and `/time-limit default`
also revoke their categories. Protected paths, project trust, Hawk
confirmations are unchanged. `/ship` provides explicit commit-and-push intent
without bypassing these gates.

Extensions are intended to read tokens at runtime from the keychain / CLIs. This is not a guarantee or a completed audit: publication checks and manual diff review are required; see [SHARING.md](SHARING.md).

## Shared panel UI

[`extensions/shared/panel.ts`](extensions/shared/panel.ts) provides centered panel
chrome, dimensions, search headers, common key decoding and a reusable list/detail
browser. `/extensions`, `/tools`, `/tool-calls`, `/conf` and `/m` adopt it; explorer,
Git changes and its attached diff preview share centered positioning, dimensions and chrome
while retaining domain controls. BTW and questionnaire use the shared conversation/form
surface, with pinned input/progress/help. All these panels cover the entire screen,
including the conversation and Pi input dock. Their bodies are centered and capped
at 180 columns, with two blank rows above/below (reduced on short terminals), and
use the remaining height without a 55-row cap. Sizing adapts on terminal resize;
editor growth no longer shrinks the panel. Existing keyboard controls, pane focus,
scrolling and dismissal remain unchanged. The explorer’s `z` still hides its tree
and narrows the document to 180 content columns. All interactive custom panels
share the kit; the non-interactive timer overlay is intentionally separate. Framework changes
propagate to adopters after `/reload`, not to panels that still use their own UI.
**One look for list + detail panels.** `/extensions`, `/tools`, `/conf`, `/m`,
`/tool-calls`, `/perms` and `/ctx` use the same split layout as the explorer and Git
changes (`renderSplit` in `panel.ts`): a 40-column list box (title row with `/ search`
on its right, rows, status, short help) beside a detail box whose title sits in the
notched top-border tab, followed by a muted facts row, the content, status and help.
The selected row is highlighted in the focused box and underlined otherwise; narrow
terminals show only the focused box.

**Dialogs are panels too.** Extension prompts that used Pi's inline dialog above the
input (sandbox, time limit, Gondolin deletion/credentials, git-checkpoint, `/hawk`,
the permission gate's full-command view) now use
[`extensions/shared/dialogs.ts`](extensions/shared/dialogs.ts): `panelSelect`,
`panelConfirm`, `panelInput`, `panelEditor`, `panelView` (or the `panelUi(ctx)`
facade). Each opens a compact card (≤ 96 columns) centred in a full-screen panel;
long bodies scroll with PgUp/PgDn while the choices stay visible, and timeouts show
a countdown. The permission/commit approval cards open the same way. Outside the TUI
they fall back to Pi's native dialogs. Pi's own dialogs and which-key are unchanged.

[`extensions/shared/ornament.ts`](extensions/shared/ornament.ts) is the retro styling kit used by every panel: stepped xterm-256 gradients from the active theme, glyph sets, brief warning-card motion (panels themselves open and close instantly) and a per-theme render cache. Preview any panel without deploying: `node scripts/visual-preview.mjs <panel|all|list>`.
See [the panel design contract and authoring guide](extensions/shared/PANELS.md).
The existing `extensions/shared` resource includes these helpers automatically.

## Configuration panel

Run `/reload`, then `/conf` to open a centered settings browser in the shared
split layout (settings with their current values on the left, details on the right). Keep `extensions/extensions-manager/index.ts` installed:
`/conf` imports its safe JSON writer. Extension factories only register handlers;
runtime settings and tool preferences are read after startup, not during loading. Select settings on the left; their description,
current value and available choices appear on the right. On narrow terminals,
press → or Enter to show details. ↑/↓ scrolls focused details; ← returns to
the list. Space edits a value or opens its native submenu. Enter edits while
focused on details. `/` searches labels/descriptions; Backspace clears the
filter. Escape returns from submenus/details, then closes the panel.

All native `/settings` options are retained, including theme, model-thinking
and warning submenus. Prose width and extension preferences use the same
saved values as `/extensions`. Changes save globally and require `/reload`;
unlike native `/settings`, this panel does not apply changes or theme previews
live. Project settings can override global values. `/settings` stays unchanged.

## File viewer keys in Apple Terminal

In the file viewer, ↑/↓ moves one displayed line, Shift+↑/↓ moves five displayed
lines, and PgUp/PgDn moves one page. Press → on a file in the browser to focus its preview; ← returns to the browser.

If Terminal.app swallows Shift+arrows or sends ordinary arrows, configure the
active profile under **Terminal → Settings → Profiles → Keyboard**. Add
**Shift + Up Arrow** and **Shift + Down Arrow**, with action **Send Text**.
For Up, press Escape followed by `[1;2A`; for Down, Escape followed by `[1;2B`.
The fields should display `\033[1;2A` and `\033[1;2B` (an actual Escape character,
not the literal backslash digits). This lets Pi distinguish modified arrows;
no terminal preferences are changed automatically by this extension.

## Shell deletion approval

**Sandboxed sessions skip these prompts.** Once the Gondolin VM is running, or the
macOS host sandbox (`pi --no-vm`, see `SANDBOX-PLAN.md`) is active, removals and
renames do not ask. The VM or the kernel sandbox already contains them. Other
dangerous-command checks (sudo, force push, …) still apply. The prompts described
below apply to unsandboxed host sessions (`--no-vm --no-sandbox`) and to any session
where the sandbox failed to start.

`permission-gate.ts` intercepts the agent's `bash` tool before execution. It does
not treat a user request such as “remove that file” as approval. Matched calls
require **Yes, run it**, unless that danger category was explicitly granted for
the session. Every dialog also offers **Allow in this session**. No, dismissal,
UI failure, aborted approval, or no UI blocks unapproved execution.
TUI and RPC clients can provide approval UI; print/JSON calls are blocked.
The dialog highlights the matched text. Long commands (more than 15 lines or very
long lines, e.g. heredoc test scripts) are condensed to the flagged lines plus
context; **View full command** opens the exact command read-only and returns to
the dialog.

**Allow in this session** grants exactly the categories listed in that dialog
(for example `git reset --hard` and `git clean -f`); later commands matching
only granted categories run without asking, while any other category still
prompts. A granted `rm deletion` authorizes subsequent removals across
`/workspace`, `/cache/npm` and `/cache/deno`, including renames and
replacements. That removal grant is shared between command preflight and the
filesystem gate, so choosing it in either dialog avoids repeated removal prompts
in both layers. State is process-memory
only and resets on session start/shutdown, including new, resume, fork and
reload. Pending approvals cannot revive a grant after a reset.

The gate runs with either backend. Gondolin is not a disposable copy of the
project: `/workspace` is a writable `RealFSProvider` mount of the host working
directory. Deleting there deletes the host file too.

### Incident and execution path (Pi 1.5.2)

1. Provider tool `functions.bash` reaches Pi's logical `bash` tool.
2. `AgentSession._beforeToolCall` (`dist/core/agent-session.js`) emits `tool_call`
   through `ExtensionRunner.emitToolCall`. A block prevents the backend from
   being invoked, including registered overrides and nested tool calls.
3. `gondolin/index.ts` registers a `bash` override, builds `createBashTool` with
   `createGondolinBashOps`, and executes `vm.exec([shellPath, "-lc", command])`.
4. The workspace mount writes the operation through to the host. Credential
   approval in `credentials.ts` governs outbound credentials, not filesystem work.

Approval was absent for two independent reasons: the old permission extension
returned before registering its hook unless host mode was explicitly selected,
and its rm pattern required force/recursive options. Plain `rm -- file` would
therefore also have missed approval in host mode. Both restrictions are removed;
the other existing dangerous-command patterns now apply in Gondolin too.

### Coverage and limits

There are now two independent gates:

- `permission-gate.ts`: command preflight, before any part of a recognized
  dangerous bash call executes (host or Gondolin).
- `gondolin/deletion-gate.ts`: host-mount filesystem enforcement, immediately
  before each `unlink`, `rmdir` or `rename` is delegated to the real host FS.
  Every host-backed mount is wrapped: `/workspace`, `/cache/npm`, `/cache/deno`.

The rm tripwire scans the **whole command**, so literal rm is covered inside
`bash/sh -c`, `env`, `command`, `exec`, `busybox`, `xargs`, `find -exec`, remote
shell strings, pipelines, conditionals, subshells, substitutions, loops and
semicolon/newline-separated commands. Absolute paths, simple quoting, escaped
letters and line continuations are recognized. It gates the entire tool call
before any part executes, not individual commands after earlier parts ran.
Conservative scanning can also prompt for rm in quoted data or comments.

**The filesystem gate does not inspect command text.** Guest filesystem RPCs
for removal converge on the protected providers, including `rm`, `unlink`,
`rmdir`, `find -delete`, Python/Node filesystem APIs, generated commands, scripts,
package-manager cleanup, and user-entered `!`/`!!` commands. Without a session
grant, each actual unlink, directory removal or rename requires **Yes, this
operation**. One-time command approval does not authorize filesystem operations;
**Allow in this session** does. Recursive removals prompt for every entry unless
a session allowance was chosen, and can partially complete if some operations
are approved and later ones denied.

All renames are gated, including moves to unused destinations: renaming removes
the source name and can replace a destination. Avoiding an existence check also
avoids an authorization race. Atomic-save tools, git and package managers may
therefore prompt for renames and temporary-file cleanup. Concurrent filesystem
dialogs are serialized across mounts. Denial, dismissal, UI errors, no UI,
cancellation or session replacement fail closed with EACCES. Host-side sync
provider removal methods always deny because they cannot await approval;
synchronous guest syscalls still use asynchronous filesystem RPCs and can prompt.

**Remaining boundaries:** This protects removal of entries on Gondolin's
host-backed mounts, not all forms of data loss. Writes, overwrites, truncation
and edits to file contents remain allowed; this is not backup/ransomware
protection. The VM's private disk is outside the policy. Host mode (`--no-vm`,
`--no-gondolin`, `PI_NO_GONDOLIN`) has only the lexical command gate, not this
filesystem enforcement. Trusted extensions/direct host processes can also bypass
the mount layer. Do not select host mode for robust deletion protection. Some
destructive git/SQL/disk commands still have independent preflight patterns.

### Activation and regression checks

Use `/reload` or restart Pi after changing the extension. Reloading also restarts
Gondolin and discards VM-local ephemeral state; it does not undo host changes.
No image rebuild or Pi package patch is needed. The protection requires this
global extension to remain loaded; disabling extensions disables the gate.

Run with Node 24+ from the repository root:

```sh
cd extensions
node --test tests/*.test.mjs
```

Tests do not execute shell deletion commands, delete host files, or start a VM.
They exercise the hook, wrapper/compound cases, fail-closed decisions, and Pi's
installed `runToolCall` preflight with a mock backend. Filesystem tests use
Gondolin's real `FsRpcService` and in-memory backend to verify denied operations
preserve entries, approved operations proceed, sync entry points deny, concurrent
prompts serialize, and cancellation/session replacement invalidate approval.
Session tests cover cross-gate and cross-mount grants, lifecycle resets, queued
requests, separately loaded helper modules and unrelated dangerous commands.
The integration test uses `~/.pi/agent/install/current-version`;
set `PI_TEST_INSTALL` to another managed install root if needed.
