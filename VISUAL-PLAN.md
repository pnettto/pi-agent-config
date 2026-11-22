# Visual refresh: plan

**Status: Wave 1 done. Next: Wave 2 lanes A–E (in parallel).**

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
- [x] **#3** open/close motion (centre unfold/collapse, ~150 ms) in `panelScreen`.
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
**Status:** todo · **Owns:** `extensions/git-changes.ts`, `extensions/tool-calls.ts`, their tests
- [ ] **#6** diff minimap on the right edge: hunk ticks + viewport marker, also
  works as a scrollbar. Minimap only (no diffstat bars). Cached per diff.
- [ ] **#17** session timeline swimlanes (you / model / tools) in `/tool-calls`,
  scrub with ←→, detail follows the cursor. The existing list view stays.

**Handoff:** —

### Lane B: File explorer
**Status:** todo · **Owns:** `extensions/file-explorer.ts`, its tests, new image-decoder helper files
- [ ] **#7** depth-coloured tree guides + breadcrumb path ribbon. No file-type glyphs.
- [ ] **#18** PNG/JPEG half-block preview. Pure-JS decoders only (no native deps:
  must work in Gondolin). No SVG. Size cap, decode on select, cache.
  New npm deps go in Handoff (Wave 3 wires them up).

**Handoff:** —

### Lane C: Footer & prompts
**Status:** todo · **Owns:** `extensions/status-footer.ts`, `extensions/permission-gate.ts`,
`extensions/commit-gate.ts`, `extensions/perms.ts`, `extensions/shared/perms-panel.ts`, their tests
- [ ] **#5** HUD footer: stepped-gradient context bar, cost sparkline. No half-moon caps.
- [ ] **#9** danger-coded prompts: hazard-tape frame for dangerous/deletion,
  calm card for routine (commit). Same choices and semantics. Move from
  `ctx.ui.select` to `ctx.ui.custom`. Keep the existing gate tests passing.

**Handoff:** —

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
**Status:** todo · **Owns:** new `extensions/ctx.ts`, `extensions/which-key.ts`,
`extensions/pulse.ts`, `extensions/splash.ts`, their tests
- [ ] **#13** `/ctx` context treemap (system / tool results / files / chat), jump to
  biggest item. Tokens ≈ chars ÷ 4, computed on open.
- [ ] **#15** which-key: leader shortcut opens an overlay grid, the next key runs an
  existing command. **Ask the user which leader key** before wiring it.
- [ ] **#19** `/pulse`: commit/session heatmap, today's time/sessions/cost, streak.
  Daily cached index built in the background; never scan all sessions on open.
- [ ] **#2** splash via `ctx.ui.setHeader` (only if confirmed public): block-letter
  logo, project/branch/model/VM, last session, quick keys. Data loads async; any
  key dismisses.

**Handoff:** —

## Wave 3: Integration

**Status:** todo · **Branch:** `visual-refresh` · **Runs in:** main checkout
**Prerequisites:** every lane is `done` or explicitly parked by the user.

- [ ] Merge each lane: `git fetch .lanes/lane-x visual/lane-x && git merge --no-ff FETCH_HEAD`.
  Resolve conflicts and keep each lane's section notes.
- [ ] Apply every lane's Handoff: approve new files in `.gitignore` +
  `public-files.json`, `resources.json`, npm deps, move local helpers into `ornament.ts`.
- [ ] **#16 (safe part):** restyle the collapsed thinking label with
  `setHiddenThinkingLabel`, if confirmed. The fading thinking text stays blocked
  (rule 1) unless a public hook appears; ask the user.
- [ ] Update the README extensions table/layout.
- [ ] All tests pass; `python3 scripts/check-public.py` is clean.
- [ ] `./setup.sh preview`, then `./setup.sh apply`; visual review with the user in Ghostty.
- [ ] Merging into `main` only on explicit request. Afterwards, remove the
  `AGENTS.md` pointer and `.lanes/`.

**Handoff:** —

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

- #15 leader key (lane E asks).

## Progress log

- 2026-11-22: plan created. No code changes yet.
- 2026-11-22: Wave 1 started: branch + plan commit, API check done.
- 2026-11-22: Wave 1 done: ornament kit, panel #1/#3, snapshots, preview script, lane clones.
- 2026-11-22: restructured into waves/lanes with "do wave N / do lane X" commands.
- 2026-11-22: user approved local commits on visual branches (rule 8).
