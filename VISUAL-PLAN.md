# Visual refresh: plan

**Status: Waves 1–2 done; Wave 3 merged and validated. Next: deploy on the host + visual review.**

## How to use this plan (agents: read first)

The user starts each agent with a short command. Find the matching section and
do **only** that part:

| User says | Section | Where the agent runs |
|---|---|---|
| `do wave 1` | [Wave 1: Foundation](#wave-1-foundation) | main checkout |
| `do lane A` … `do lane E` | [Wave 2: Lanes](#wave-2-lanes) | that lane's clone (`.lanes/lane-x`) |
| `do wave 3` | [Wave 3: Integration](#wave-3-integration) | main checkout |
| `plan status` | Summarize every section's status and blockers; change nothing | anywhere |

Before you start:
1. Read this whole file and `AGENTS.md`.
2. Check that the section's **Prerequisites** are met. If not, stop and tell the user.
3. Stay inside the files your section **owns**. If you need something outside them,
   write it under your section's **Handoff** instead.
4. When you finish (or stop), update **only your own section**: status, checkboxes
   and handoff notes. Lanes never edit other sections, which avoids merge conflicts.
   Then summarize for the user.

## Goal

Make Pi's panels and chrome feel playful, immersive and inspiring, with a
**retro terminal** character, while keeping all functionality, key bindings and
behaviour unchanged.

## Hard rules (all agents)

1. **Public Pi extension API only.** Nothing that can break on Pi updates: no
   monkey-patching, prototype overrides or private methods (unlike
   `prose-width.ts`). If something needs internals, stop and ask the user.
2. **One look, full strength.** No "flair level" setting and no off switch.
3. **Stepped colour (retro).** Gradients are drawn as 4–6 discrete xterm-256 bands
   between theme colours, not smooth truecolor. The target terminal is Ghostty.
4. **Performance:** cache rendered pieces per (width, theme). Animations run only in
   short bursts (≤ ~200 ms, ≤ 30 fps) or slow ambient timers that stop when idle or
   closed. Slow scans run in the background and are cached. Never block startup
   or input.
5. **Functionality is unchanged:** same keys, focus, scrolling, dismissal and mouse handling.
6. **Use `shared/ornament.ts` for all styling.** After Wave 1 its interface is
   **frozen**. Lanes that need more write a local helper and note it in Handoff
   so the integrator can move it into the shared file.
7. **Branches:** never work on `main`. Wave 1 and Wave 3 use `visual-refresh`;
   lanes use `visual/lane-x`.
8. **Commits:** local commits on `visual-refresh` and `visual/lane-*` are allowed
   **only if the line below says APPROVED**. Never push and never merge into `main`
   without a separate explicit request.
   - Local commits on visual branches: **APPROVED** (user, 2026-11-22). No push, no merge into `main`.
9. **Don't deploy from lanes.** Only Wave 3 runs `./setup.sh apply`. Lanes check
   their work with snapshot tests and the preview script.
10. **Don't touch shared files from lanes:** `README.md`, `.gitignore`,
    `public-files.json`, `resources.json`, `AGENTS.md`, `shared/ornament.ts`,
    `shared/panel.ts`. New files are added with `git add -f` and listed in Handoff;
    Wave 3 approves them.

## Wave 1: Foundation

**Status:** done · **Branch:** `visual-refresh` · **Runs in:** main checkout

**Prerequisites:** rule 8 approved (done). The first commit on `visual-refresh` must
contain exactly: `VISUAL-PLAN.md`, `AGENTS.md` (pointer), `.gitignore` +
`public-files.json` (approve `VISUAL-PLAN.md` for tracking) and `README.md`
(layout line), so lane clones get them.

**Owns:** `shared/ornament.ts` (new), `shared/panel.ts`, `extensions/tests/`
(snapshot helpers), `scripts/visual-preview.mjs` (new), this file.

**Tasks**
- [x] Create branch `visual-refresh`; commit the plan + `AGENTS.md` pointer (6fa1891).
- [x] **API check** in the installed Pi docs
  (`~/.pi/agent/install/releases/<version>/node_modules/@earendil-works/pi-coding-agent/docs`
  and `examples/extensions/`). Record results in [API findings](#api-findings):
  `ctx.ui.setHeader` (#2), live theme switching (#20),
  `ctx.ui.setHiddenThinkingLabel` (#16), next-key capture overlay (#15).
- [x] `shared/ornament.ts`: palette from the active theme, `bands(from, to, n)` stepped
  gradient, border and glyph sets, motion helper (frame timer + `requestRender`,
  auto-stop), render cache. Document its interface at the top of the file.
- [x] **#1** stepped-gradient border, notched title tab, focused-pane pulse, dimmed
  unfocused pane (in `shared/panel.ts`).
- [x] **#3** `panelScreen` opens and closes instantly (the original unfold/collapse was removed).
  Input stays responsive.
- [x] Snapshot test helpers + snapshots for existing panels at widths 60/120/180.
- [x] `scripts/visual-preview.mjs <panel>`: renders a panel with mock data to
  stdout so anyone can view it in Ghostty without deploying.
- [x] Freeze the ornament interface; commit; create lane clones (see
  [Lane setup](#lane-setup)).

**Handoff:**
- **Frozen interface:** `extensions/shared/ornament.ts` (documented at the top): `palette`, `xterm256`,
  `bands`, `borderBands`, `pulseBands`, `ink`, `inkBg`, `gradient`, `faint`, `GLYPH`, `createMotion`,
  `createAmbient`, `motionEnabled`, `cached`. Motion is off under `node --test`/non-TTY;
  tests force it with `globalThis[Symbol.for('pi.ornament.motion')] = true`.
- **`panel.ts` additions:** `chrome.border(true, tabLabel?)` (notched tab, wide only; `chrome.title()`
  moves its label into the tab automatically and `finish()` swaps it in); `panelPage` puts its title in
  the tab on wide layouts (one more body row); `panelDismiss(done)` collapses the newest `panelScreen`
  then calls `done` (input ignored while collapsing). The browser pulses its divider on a focus change
  and dims the unfocused pane with `faint`. Panels that build their own top row (explorer, git, extensions
  manager top) get the gradient frame but need `border(true, title)` to adopt the tab (lanes A/B).
- **Tests:** in Gondolin, install Pi once:
  `mkdir -p /tmp/pi && cd /tmp/pi && npm init -y && npm i --prefer-offline @earendil-works/pi-coding-agent@1.5.2 jiti`,
  then `cd extensions && PI_NODE_MODULES=/tmp/pi/node_modules node --test tests/*.test.mjs extensions-manager/*.test.mjs`.
  Result after Wave 1: 201 pass. 3 fail only because of the sandbox (deletion-gate: Gondolin node_modules
  missing; permission-gate, prose-width: hard-coded `~/.pi` install path); the same 3 failed before.
- **Snapshots:** `extensions/tests/visual.test.mjs` + `visual-fixtures.mjs` (fixtures: browser, page,
  tool-calls, models, questionnaire, btw, perms) at 60/120/180 columns, ANSI stripped, in
  `extensions/tests/__snapshots__/`. Update with `UPDATE_SNAPSHOTS=1`. Lanes add fixtures for their
  own panels in a **new** file (e.g. `tests/visual-lane-a.test.mjs`, importing `visual-fixtures.mjs` and
  its exported `matchSnapshot` helper pattern) to avoid merge conflicts, and list new files in Handoff.
- **vm harnesses:** `conf.test.mjs` / `file-explorer.test.mjs` now inline ornament + panel through
  `tests/inline-panel.mjs`. Code inside `panel.ts`/`ornament.ts` must stay `export const|function` only
  (no classes/enums) so that inlining keeps working.
- **Preview:** `PI_NODE_MODULES=/tmp/pi/node_modules node scripts/visual-preview.mjs <panel|all|list> [--width N] [--rows N] [--light]`.
- **Touched outside Owns (needed to keep tests green):** `extensions/extensions-manager/extensions.test.mjs`
  (title now in the tab), `extensions/shared/PANELS.md` (ornament section), `.gitignore` + `public-files.json`
  (approved the new files). README unchanged; Wave 3 updates the table/layout.
- **Lane clones:** `git -C .lanes/lane-x config core.hooksPath .githooks` is set so the Gitleaks hooks run.

## API findings

Checked against Pi 1.5.2 (`docs/extensions.md`, `dist/core/extensions/types.d.ts`, examples):
- `ctx.ui.setHeader(factory | undefined)` (#2): **public** (example `custom-header.ts`).
- Live theme switch (#20): **public**: `ctx.ui.setTheme(name | Theme)`, `getAllThemes()`, `getTheme(name)` (example `mac-system-theme.ts`).
- `ctx.ui.setHiddenThinkingLabel(label?)` (#16): **public** (example `hidden-thinking-label.ts`).
- `ctx.ui.setWorkingIndicator({frames, intervalMs})`: **public**.
- Next-key capture (#15): **public**: `pi.registerShortcut` for the leader + `ctx.ui.custom(..., {overlay:true})` whose `handleInput` gets the next key; `ctx.ui.onTerminalInput` also exists.
- Colour math for `ornament.ts`: `theme.colors` (concrete `Color` per token) plus `mixColors`, `colorToRgb`, `indexedColor` exported from `@earendil-works/pi-tui` are public (docs/tui.md "Apply themes correctly").

## Lane setup

Run once after Wave 1 is committed, in the main checkout. `.lanes/` is git-ignored.
Lanes are full clones, not worktrees, because Gondolin only mounts the folder Pi
starts in, and a worktree's `.git` points outside it.

```sh
cd ~/Development/pi-agent-config
for l in a b c d e; do
  git clone -q -b visual-refresh . .lanes/lane-$l
  git -C .lanes/lane-$l switch -c visual/lane-$l
  git -C .lanes/lane-$l config core.hooksPath .githooks
done
```

Then open one Ghostty tab per lane: `cd .lanes/lane-a && pi`, and say `do lane A`.

## Wave 2: Lanes

**Prerequisites for every lane:** Wave 1 status is `done`; you are inside
`.lanes/lane-x` on branch `visual/lane-x`.
**Done when:** tasks ticked, existing + new tests pass, snapshots updated,
preview checked, work committed on the lane branch (if rule 8 allows), Handoff written.

### Lane A: Git & timeline
**Status:** done · **Owns:** `extensions/git-changes.ts`, `extensions/tool-calls.ts`, their tests
- [x] **#6** diff minimap on the right edge: hunk ticks + viewport marker, also
  works as a scrollbar. Minimap only (no diffstat bars). Cached per diff.
- [x] **#17** session timeline swimlanes (you / model / tools) in `/tool-calls`,
  scrub with ←→, detail follows the cursor. The existing list view stays.

**Handoff:**
- **#6 minimap** (`git-changes.ts`): one column (plus gap) inside the preview frame's right edge, shown
  for real diffs when the preview is ≥ 24 inner columns. Marks: `─` hunk (accent), `▐` added (success),
  deleted (error), mixed (warning); `│` track. Viewport thumb = thicker glyphs (`┃ ━ █`) on a stepped
  `selectedBg` xterm-256 background. Marks are cached per displayed diff rows + height; only the thumb is
  recomputed per frame. Left press/click on the column (±1 col) jumps there and captures the drag; release
  ends it; keyboard focus is unchanged. Pure helpers `minimapMarks`, `minimapThumb`, `minimapJump`.
  Also adopted the notched tab for the preview pane (wide only): heading `PREVIEW/DIFF · file` moved
  into the tab, the freed row shows `N hunks · +a −d` (text only, no bars). The 40-col list pane is
  narrow, so it keeps its title row.
- **#17 timeline** (`tool-calls.ts`): `t` in the list (not while searching) swaps in the timeline; `t`/Esc
  back to the list (cursor kept), `q` closes with the collapse. Keys: ←→ scrub (also h/l), Shift+←→ 5,
  Home/End (g/G), `[` `]` previous/next turn, `e` next error (wraps), ↑↓/PgUp/PgDn/wheel scroll detail,
  click a lane cell to jump. Ordinal axis (one slot per event, ≤ 4 cols each); long sessions share columns
  (error > pending > others). Lane cells cached per width. Exported `createTimeline` for tests.
  List view, its keys and export are unchanged except the help text (`t timeline`).
- **Local helpers to consider for `ornament.ts`:** none needed beyond per-feature colour lookups
  (`cached(theme, 'git-changes:minimap' | 'tool-calls:timeline', …)` mapping palette → xterm256), which
  could become a shared `xtermPalette(theme)` helper.
- **Files outside Owns touched:** `extensions/tests/file-explorer.test.mjs` line 499 (`lines[3]` →
  `lines[2]`: the git preview heading is now in the tab). This file is shared with lane B; trivial merge.
- **New files**, approved in `.gitignore` + `public-files.json` on this lane (user-approved exception to rule 10,
  because the pre-commit hook rejects unapproved files; expect trivial merge conflicts there in Wave 3):
  `extensions/tests/visual-lane-a.test.mjs`, `extensions/tests/__snapshots__/tool-calls-timeline.txt`,
  `extensions/tests/__snapshots__/git-changes-minimap.txt`. Updated: `__snapshots__/tool-calls.txt` (help row).
- **Preview script:** `visual-preview.mjs` only knows `visual-fixtures.mjs`; Wave 3 could add
  `tool-calls-timeline` / `git-changes` fixtures there (the lane-A test builds them; the git one needs a temp repo).
- **Tests:** 208 pass; the same 3 sandbox-only failures as after Wave 1 (deletion-gate, permission-gate, prose-width).
  `tsc --strict` is clean for both files (one pre-existing error in `extensions-manager/index.ts`).

### Lane B: File explorer
**Status:** done · **Owns:** `extensions/file-explorer.ts`, its tests, new image-decoder helper files
- [x] **#7** depth-coloured tree guides + breadcrumb path ribbon. No file-type glyphs.
- [x] **#18** PNG/JPEG half-block preview. Pure-JS decoders only (no native deps:
  must work in Gondolin). No SVG. Size cap, decode on select, cache.
  New npm deps go in Handoff (Wave 3 wires them up).

**Handoff:**
- **No npm deps.** Decoders are hand-written in `extensions/shared/image-preview.ts` (node:zlib + worker_threads only):
  PNG (all colour types/depths, tRNS, Adam7, partial on truncation), baseline + progressive Huffman JPEG
  (grey, YCbCr, RGB, Adobe CMYK/YCCK, restart markers). Arithmetic/lossless JPEG → "unavailable" message.
  JPEGs ≥ 8×box decode DC only (1/8 scale) and skip progressive AC scans. Caps: 24 MB file, 64 MP.
  Decoding runs in one lazy `Worker` (eval of `imagePreviewDecoder.toString()`, so the decoder must stay
  self-contained; a test checks it), newest request wins, LRU of 16 thumbnails (≤ 200 px), worker stops when
  the panel closes. Falls back to an async main-thread decode if workers are unavailable.
- **Rendering:** `▀` half-blocks, xterm-256 via `ornament.xterm256`, no dithering (stepped bands), transparent pixels
  stay on the terminal background; memoised per (file, cols, rows).
- **Explorer changes:** tree guides `│ ├╴ └╴` keep 2 columns per level (layout/mouse rows unchanged); the title row
  is `Explorer · ` + a background-band breadcrumb ribbon of the selected row's folder (middle crumbs → `…`, then
  root/last shortened). Wide preview pane (≥ 68 cols) adopts the notched tab (`PREVIEW · path`) and uses the
  freed row for file facts (`Text · N lines · size`, `PNG · W×H · size`, `Folder · open`). Keys/focus unchanged.
- **Local helper to move into `ornament.ts`:** `depthBands(theme)` in `file-explorer.ts`: 6 stepped bands
  accent → success → warning → accent (the frame gradient is too subtle per level), cached per theme.
- **New files (approve in `.gitignore` + `public-files.json`; `extensions/shared` already deploys):**
  `extensions/shared/image-preview.ts`, `extensions/tests/image-preview.test.mjs`,
  `extensions/tests/visual-lane-b.test.mjs`, `extensions/tests/visual-lane-b-fixtures.mjs`,
  `extensions/tests/__snapshots__/explorer.txt`, `extensions/tests/__snapshots__/explorer-image.txt`.
- **Preview script:** add `Object.assign(fixtures, laneBFixtures)` (from `visual-lane-b-fixtures.mjs`) in
  `visual-fixtures.mjs` so `visual-preview.mjs explorer|explorer-image` works.
- **Tests:** `file-explorer.test.mjs` now also inlines `shared/image-preview.ts` and passes `zlib`, `Worker`,
  `colorToRgb` into the vm; one assertion moved (`PREVIEW` is in the tab row now). Full suite: 213 pass,
  same 3 sandbox-only failures as Wave 1.
- **README:** mention PNG/JPEG preview + tree guides in the file-explorer row.

### Lane C: Footer & prompts
**Status:** done · **Owns:** `extensions/status-footer.ts`, `extensions/permission-gate.ts`,
`extensions/commit-gate.ts`, `extensions/perms.ts`, `extensions/shared/perms-panel.ts`, their tests
- [x] **#5** HUD footer: stepped-gradient context bar, cost sparkline. No half-moon caps.
- [x] **#9** danger-coded prompts: hazard-tape frame for dangerous/deletion,
  calm card for routine (commit). Same choices and semantics. Move from
  `ctx.ui.select` to `ctx.ui.custom`. Keep the existing gate tests passing.

**Handoff:**
- **Approvals done in this lane (user OK'd, option 1):** the pre-commit hook rejects files missing from
  `public-files.json`, so the lane added its 7 new files to `.gitignore` + `public-files.json` (pure additions
  next to the Wave 1 entries; expect trivial merge conflicts there). `check-public.py` passes.
- **New files (already approved in `.gitignore` + `public-files.json`, see above):**
  `extensions/shared/gate-card.ts` (deployed via the existing `extensions/shared` resource dir; no `resources.json` change),
  `extensions/tests/visual-lane-c.test.mjs`, `extensions/tests/visual-lane-c-fixtures.mjs`,
  `extensions/tests/__snapshots__/{footer,gate-danger,gate-long,gate-commit}.txt`.
- **#5 footer:** `status-footer.ts` exports `contextBar(theme, pct)` (10 `▰▱` slots; each filled slot keeps the
  band of its position on a 6-step success → warning → error heat scale, so the bar heats up as it fills) and
  `costSparkline(theme, costs)` (`▁…█`, last 8 prompts, cost per user prompt, stepped dim → warning, shown after
  `$x.xx`, hidden with `showCost: false`). Both cached per theme. Pie, % colour thresholds and layout unchanged.
- **#9 gates:** `shared/gate-card.ts` = `createGateCard` + `askGate`. TUI (`ctx.mode === "tui"`) → `ctx.ui.custom`
  card with `blocked: { kind: "question" }` (same OSC status as select); all other modes (RPC, tests) still call
  `ctx.ui.select` with the exact old title/options. Keys: ↑↓ / j k (wrap), Enter, Esc = cancel (→ blocked). An
  abort of `ctx.signal` closes the card (→ blocked). "View full command" loop unchanged. Danger = ▚▞ hazard tape
  (stepped warning → error, short ≤180 ms crawl on open) + warning rails, title "DELETION" for rm-only, else
  "DANGEROUS COMMAND"; calm = shared `panelChrome` gradient frame with notched "✓ Commit" tab.
  Gates load `gate-card.ts` with a dynamic import only in TUI, because `permission-gate.test.mjs` imports the gate
  with plain Node (no pi-tui resolution). A tiny `askCard` wrapper is duplicated in both gates for that reason.
- **Candidates for `ornament.ts` (Wave 3):** the hazard tape (`buildTape` in `gate-card.ts`) and the footer heat
  scale (`heatBands` in `status-footer.ts`: `bands(success, warning, 3) + bands(warning, error, 4).slice(1)`).
  Note: on the dark theme warning and error are close, so the tape shows only ~3 distinct xterm bands.
- **Preview:** `scripts/visual-preview.mjs` only reads `visual-fixtures.mjs`. Add
  `await import('../extensions/tests/visual-lane-c-fixtures.mjs')` before it (the file registers `footer`,
  `gate-danger`, `gate-long`, `gate-commit` into the shared `fixtures` map).
- **Follow-ups outside this lane:** `gondolin/deletion-gate.ts` and `gondolin/credentials.ts` still use
  `ctx.ui.select`; they could adopt `askGate` (danger tone) later. `perms.ts` / `perms-panel.ts` unchanged
  (already on the shared browser panel).
- **Tests:** full suite 226 pass with `PI_TEST_INSTALL` pointing at a fake install
  (`/tmp/piinst/current-version` = `1.5.2`, `releases/1.5.2/node_modules` → `/tmp/pi/node_modules`), which also
  makes `permission-gate.test.mjs` runnable in Gondolin. Only `deletion-gate.test.mjs` fails (sandbox, pre-existing).

### Lane D: Models & moods
**Status:** done · **Owns:** `extensions/models.ts`, `themes/` (new variants), new `extensions/moods.ts`, their tests
- [x] **#8** `/m` model cards: cost + context bars, ★ for In Focus, shadow on
  selection. No speed bar; registry data only.
- [x] **#20** moods (aurora / ember / tide / paper) with live preview + auto by time
  of day. If [API findings](#api-findings) show no public live switch, ship static
  themes only and note it in Handoff.

**Handoff:**
- **New files:** `extensions/moods.ts`, `themes/aurora.json`, `themes/ember.json`, `themes/tide.json`,
  `themes/paper.json`, `extensions/tests/visual-lane-d.test.mjs`, `extensions/tests/__snapshots__/moods.txt`.
  The pre-commit publication hook blocks unapproved files, so with the user's OK (exception to rule 10) they are
  **already approved** in `.gitignore` + `public-files.json` on this branch; expect small merge conflicts there.
- **`resources.json`:** add `extensions/moods.ts` to `extensions` and the 4 theme files to `themes`
  (themes are listed per file). `/mood` reports "not installed" until they are deployed.
- **README:** new row `moods.ts`: `/mood` picker (Auto / Aurora / Ember / Tide / Paper), `/mood <name|auto>`
  applies directly; Auto = tide 06–16, ember 16–21, aurora 21–06, checked on session start and prompt start
  (no timer), paused while a non-mood theme is active. Update the `/m` row: retro model card (★/☆ title tab,
  log-scale context/output bars, cost bars vs. the priciest listed model, drop shadow), ★ before In Focus
  list entries. Layout line: `themes/` now also holds the 4 moods.
- **Bug for `ornament.ts` (blocks correct colours after any theme switch):** `cached(theme, …)` keys on the
  object it gets, but `ctx.ui.custom` passes Pi's global `theme` **Proxy**, whose identity never changes. So
  `palette`, `borderBands`, `pulseBands` and `panelChrome().border` stay in the old colours after `/mood`,
  Auto or `/settings` switch themes (until `/reload`). One-line fix in `cached`: key on
  `(theme as { colors?: object }).colors ?? theme` (`Theme.colors` is a new frozen object per instance).
  `models.ts` already does this locally; the moods panel avoids it by rendering with concrete Theme instances.
- **Local helpers to consider moving:** `models.ts` `detailMeasure(width)` mirrors `createBrowserPanel`'s
  detail column so the card never wraps; cleaner would be `details(item, width)` in `panel.ts`. `renderModelCard`
  has a column-aware gradient edge (same as panel's `inkCols`) and a stepped bar (`█` fill per band, `░` track),
  both good `ornament.ts` candidates (`bar(fraction, width, steps)`).
- **Preview script:** add a `moods` fixture to `visual-fixtures.mjs` (`createMoodPanel` with themes from
  `loadThemeFromPath('themes/<name>.json')`). Lane D's fixtures live in `visual-lane-d.test.mjs` only.
- **Touched outside Owns:** `extensions/tests/panel.test.mjs` (row regex accepts the ★ prefix) and
  `extensions/tests/__snapshots__/models.txt` (card).
- **Decisions:** live switch is public, so moods apply live. Because the panel is full-screen, the preview is
  the panel itself re-rendered in the highlighted mood (frame, swatches, sample chat/code/diff/tool rows);
  Pi's theme only changes on Enter via `setTheme(name)` (persisted like `/settings`), so Esc never writes
  settings or clobbers a `light/dark` theme pair. Auto stays dark (tide/ember/aurora): paper is a light theme
  and the clock cannot change the terminal background, so it is manual only. Mood gradients were tuned to give
  ≥ 4 distinct xterm-256 frame bands each (tested).
- **Tests:** 209 pass (201 + 8 new); the same 3 sandbox-only failures as Wave 1.

### Lane E: New surfaces
**Status:** done · **Owns:** new `extensions/ctx.ts`, `extensions/which-key.ts`,
`extensions/pulse.ts`, `extensions/splash.ts`, their tests
- [x] **#13** `/ctx` context treemap (system / tool results / files / chat), jump to
  biggest item. Tokens ≈ chars ÷ 4, computed on open.
- [x] **#15** which-key: leader shortcut opens an overlay grid, the next key runs an
  existing command. **Ask the user which leader key** before wiring it. (User chose `ctrl+space`; changed to `ctrl++` (Ctrl+Plus) in Wave 3 because macOS takes Ctrl+Space for input sources.)
- [x] **#19** `/pulse`: commit/session heatmap, today's time/sessions/cost, streak.
  Daily cached index built in the background; never scan all sessions on open.
- [x] **#2** splash via `ctx.ui.setHeader` (only if confirmed public): block-letter
  logo, project/branch/model/VM, last session, quick keys. Data loads async; any
  key dismisses.

**Handoff:**
- **Rule 10 exception (user-approved):** the new files below are already approved in this lane's `.gitignore` and
  `public-files.json` (the pre-commit hook blocks unapproved files), inserted after the `tool-calls.txt` snapshot
  entries; expect a small merge conflict there. Wave 3 still adds the four extensions to `resources.json`.
- **New files:**
  `extensions/ctx.ts`, `extensions/which-key.ts`, `extensions/pulse.ts`, `extensions/splash.ts`,
  `extensions/tests/lane-e.test.mjs`, `extensions/tests/visual-lane-e.test.mjs`,
  `extensions/tests/visual-lane-e-fixtures.mjs`, `extensions/tests/__snapshots__/{ctx,which-key,pulse,splash}.txt`.
  No npm deps.
- **New local-only file (never track; add to the AGENTS/SHARING local-only list):** `<agentDir>/pulse-index.json`
  (the /pulse cache: per-session-file day stats + per-repo commit days).
- **README table rows:** `/ctx` context treemap (estimate, chars ÷ 4; images 1,200 tok);
  which-key (`Ctrl+Space`, then a key: e explorer, g changes, m models, k ctx, u pulse, t tool-calls, b btw,
  x extensions, o tools, c conf, p perms, f footer, l time-limit, s sandbox, v gondolin; only registered commands
  are shown; runs via `pi.sendUserMessage('/cmd', { expandPromptTemplates: true })`, which executes extension
  commands immediately and never sends a prompt); `/pulse` heatmaps (Tab: sessions / active time / cost,
  commits on the right when wide), today, streak, 30–60 day cost sparkline, last 7 days; splash header on
  startup and `/new` (any key or a prompt dismisses it).
- **Pulse index policy:** loaded at `session_start`; refreshed in the background 5 s later only if older than
  30 min (incremental: re-reads files whose size/mtime changed, skips files older than 400 days, prunes
  deleted ones, yields between files). Opening `/pulse` uses the index + the live current session; it only
  builds in the background when no index exists yet. `r` refreshes on demand. Active time = gaps ≤ 5 min.
- **Local helpers that could move into `ornament.ts`:** `xtermLuma(index)` + `clip(text, width)` in `ctx.ts`
  (black/white label text on a band background; plain clip because `truncateToWidth`'s ellipsis inserts a
  reset that kills the background); `allocate(sizes, total, min)` largest-remainder split in `ctx.ts`.
- **Preview script:** lane fixtures are not in `scripts/visual-preview.mjs` (Wave 1 file). Preview with
  `PI_NODE_MODULES=… node extensions/tests/visual-lane-e-fixtures.mjs <ctx|which-key|pulse|splash|all> [--width N] [--rows N] [--light]`;
  Wave 3 can merge `fixtures` from that file into `visual-fixtures.mjs`/the preview script.
- **Splash vs. other extensions:** it replaces the built-in header (logo + key hints) only until dismissed;
  dismissed it renders nothing (it does not restore the built-in header). `splash.ts` imports `splashKeys`
  from `which-key.ts`.
- **Tests:** 215 pass (201 + 14 new); the same 3 sandbox-only failures as Wave 1. A real Pi 1.5.2 TUI smoke run
  (pty) showed the splash, dismissal on a key, Ctrl+Space → `k` opening `/ctx`, and `/pulse` with git commits.

## Wave 3: Integration

**Status:** in progress (deploy + visual review left) · **Branch:** `visual-refresh` · **Runs in:** main checkout
**Prerequisites:** every lane is `done` or explicitly parked by the user. (All five done; lane B's
work was staged but blocked by the publication hook, so Wave 3 approved its files and committed it, with the user's OK.)

- [x] Merge each lane: `git fetch .lanes/lane-x visual/lane-x && git merge --no-ff FETCH_HEAD`.
  Resolve conflicts and keep each lane's section notes. (Only `.gitignore` / `public-files.json` conflicted: unions.)
- [x] Apply every lane's Handoff: approve new files in `.gitignore` +
  `public-files.json`, `resources.json`, npm deps, move local helpers into `ornament.ts`.
- [x] **#16 (safe part):** restyle the collapsed thinking label with
  `setHiddenThinkingLabel`, if confirmed. The fading thinking text stays blocked
  (rule 1) unless a public hook appears; ask the user.
- [x] Update the README extensions table/layout.
- [x] All tests pass; `python3 scripts/check-public.py` is clean.
- [ ] `./setup.sh preview`, then `./setup.sh apply`; visual review with the user in Ghostty.
  **Must run on the host**: the live `~/.pi/agent` is not mounted inside Gondolin.
- [ ] Merging into `main` only on explicit request. Afterwards, remove the
  `AGENTS.md` pointer and `.lanes/`.

**Handoff:**
- **ornament.ts:** `cached()` now keys on `theme.colors` (lane D bug: Pi's theme Proxy never changes identity,
  so panels kept old colours after `/mood`); `models.ts` local workaround removed. Moved in: `heatBands`
  (footer), `depthBands` (explorer), `xtermLuma` (ctx; still re-exported from `ctx.ts`). Left local on purpose:
  `buildTape` (already in `shared/gate-card.ts`), `allocate`/`clip` (treemap-specific), models card bar/edge.
- **#16:** new `extensions/thinking-label.ts`: `░▒▓ thinking ▓▒░` in the frame gradient via
  `ctx.ui.setHiddenThinkingLabel`, re-applied on `turn_start` when the theme changed. Test: `tests/thinking-label.test.mjs`
  (also covers the Proxy cache fix). Fading thinking text stays out of scope.
- **resources.json:** + `ctx`, `moods`, `pulse`, `splash`, `thinking-label`, `which-key` extensions and the 4 mood themes.
  No npm deps from any lane.
- **Local-only:** `pulse-index.json` added to the lists in `AGENTS.md` and `SHARING.md`.
- **Preview:** `scripts/visual-preview.mjs` now also lists lane B/C/E fixtures and `moods`. Lane A's timeline/minimap
  fixtures still live only in `visual-lane-a.test.mjs`.
- **Tests:** 271/272 pass (`PI_TEST_INSTALL` fake install as in lane C's note); only `deletion-gate.test.mjs` fails
  (sandbox: Gondolin node_modules missing, pre-existing). `check-public.py` clean.
- **Leader key:** `ctrl++` (Ctrl+Plus; Ghostty sends `CSI 43;5u`), plus `ctrl+shift+=` for terminals that report only the base key. Ctrl+Space never reached the terminal (macOS input-source shortcut); Ctrl+A was tried and dropped. `defaults/keybindings.json` unchanged.
- **Follow-ups (not done):** `gondolin/deletion-gate.ts` and `gondolin/credentials.ts` could adopt `askGate`.

## Not in scope

- **#12** tool-call cards: skipped by the user.
- **#14** command palette: skipped (the user said "go", then "skip").
- **#4, #10, #11:** not selected.
- **#16 fading thinking text:** blocked by rule 1. Only the collapsed label is in scope.

## Decisions

- Public API only; one full-strength look; stepped retro colour; Ghostty.
- #5 no caps; #6 minimap only; #7 no glyphs; #8 no speed bar; #18 PNG/JPEG only.
- Parallel work: user-started agents per wave/lane (no subagent extension);
  lane clones under `.lanes/`; lanes edit only their own section here.

## Open questions

- #15 leader key: resolved, `ctrl++` (Ctrl+Plus).

## Progress log

- 2026-11-22: plan created. No code changes yet.
- 2026-11-22: Wave 1 started: branch + plan commit, API check done.
- 2026-11-22: Wave 1 done: ornament kit, panel #1/#3, snapshots, preview script, lane clones.
- 2026-11-22: restructured into waves/lanes with "do wave N / do lane X" commands.
- 2026-11-22: user approved local commits on visual branches (rule 8).
- Wave 3: lanes A–E merged into `visual-refresh`, handoffs applied, #16 label added, README updated; tests + public check green.
- 2026-11-22: Lane B done: tree guides, breadcrumb ribbon, pure-JS PNG/JPEG half-block preview.
