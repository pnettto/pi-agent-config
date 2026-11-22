# Lanes: plan

**Status: Wave 0 not started.** Nothing implemented yet. Next: `do wave 0` in the main checkout.

Goal: turn the "plan → waves → parallel lanes → integrate" workflow from the visual
refresh (see `VISUAL-PLAN.md`) into a first-class, observable Pi feature (`/lanes`),
and **build it using an improved manual version of that same workflow** ("Process v2"
below). Each manual convention we follow here is a feature the extension will automate,
so this project is also the extension's first test.

## How to use this plan (agents: read first)

| User says | Section | Where the agent runs |
|---|---|---|
| `do wave 0` | [Wave 0: Preflight](#wave-0-preflight-and-spikes) | main checkout (conductor) |
| `do wave 1` | [Wave 1: Core](#wave-1-core) | main checkout |
| `launch wave 2` | [Launching lanes](#launching-lanes) | main checkout (conductor) |
| `do lane A` … `do lane D` | [Wave 2: Lanes](#wave-2-lanes) | that lane's clone (`.lanes/lane-x`) |
| `plan status` | [Conductor: plan status](#conductor-plan-status) | main checkout; read-only |
| `broadcast: <text>` | [Conductor: broadcast](#conductor-broadcast) | main checkout |
| `verify lane X` | [Definition of done](#definition-of-done-evidence) | main checkout; read-only |
| `do wave 3` | [Wave 3: Integration and first live run](#wave-3-integration-and-first-live-run) | main checkout |

Before you start:
1. Read this whole file and `AGENTS.md`.
2. Check your section's **Prerequisites**. If one is not met, stop and say which.
3. Stay inside the files your section **owns** (its `lane` block). Anything else goes
   in your **Handoff**, except the publication files (rule 9).
4. Update **only your own section** (status, checkboxes, handoff). Then summarize.

## UX principles (what "good" means here)

1. **One tab, the conductor.** You talk to one Pi; lanes are background workers you can
   peek at or take over, never tabs you have to babysit.
2. **Interrupt only for judgment.** The only things that ping you are questions (inbox)
   and stalls. Everything else is glanceable (board, footer).
3. **Ask once.** Approvals are collected up front on one sheet. Identical questions from
   several lanes are answered once ("apply to all lanes").
4. **"Done" is a proven claim, not a lane saying so.** It needs a commit, passing tests and a filled Handoff.
5. **Readable plan, structured enough to parse.** The plan stays Markdown a human
   enjoys reading; small fenced JSON blocks carry what the tool needs.
6. **Same look as the rest of Pi.** Built on `shared/panel.ts` + `shared/ornament.ts`
   (retro stepped colour, notched title tabs, gradient frames).
7. **Safe by default.** Public extension API only. The git approval rules (no commit or
   push without approval) apply to every lane. Credentials stay brokered by Gondolin.

## Background: what we learned (2026-11-22)

From the visual refresh sessions (`~/.pi/agent/sessions/*pi-agent-config*`):
planning 67 min ($1.89) → Wave 1 17 min → 4 of 5 lanes finished code in 8–14 min → Wave 3
merge in 5 min (only union conflicts) → merged PR. ~85 min build, ~$24 total.

| Pain | Evidence | Fix (Process v2 rule → extension feature) |
|---|---|---|
| Same blocker hit 5× | rule 10 vs the publication pre-commit hook; you answered it 4×; lane B said "done" but never committed | Preflight hook dry-run (W0) → `/lanes check`; evidence-gated done → done gate |
| No visibility | lane B hung ~15 min on two image `read`s; "are you stuck?" | Stall protocol → watchdog + `stalled` chip |
| You were the dispatcher | asked for perms flags, paste commands, "what next?"; typed `do wave 3` in lane E's tab | `launch wave 2` / `plan status` → `/lanes go` + wave gates on the board |
| Plan copies drifted | lane E saw A–D as `todo` | Conductor aggregates all clones → canonical `status.json` |
| Late host-only surprise | Ctrl+Space swallowed by macOS, found after merge | Host checklist per plan → review step |
| Cross-lane discovery stuck | lane D found the `cached()` theme-Proxy bug affecting all lanes; others learned at Wave 3 | Broadcast inbox file → `lane_broadcast` |
| Manual chores | clones, `hooksPath`, union resolver, cleanup | `scripts/lanes.mjs` (W1) → `/lanes init/merge/clean` |

What already worked and must stay: plan as shared memory; `do X` commands; file
ownership + frozen interface (merge stayed boring); prerequisites (agents stopped
instead of guessing); Handoff boxes (integration took 5 min); snapshot tests + preview.

### How this compares (summary)

- **Claude Code agent teams** ([docs](https://code.claude.com/docs/en/agent-teams)): agent
  panel (↑↓, Enter to view/message, `x` stop), shared task list with dependencies,
  `TaskCompleted` hook (exit 2 = not done). Borrow: a done gate and a light messaging channel.
- **GitHub mission control** ([blog](https://github.blog/ai-and-ml/github-copilot/how-to-orchestrate-agents-using-mission-control/)):
  live logs, steer mid-run. Borrow: drift signals on the board.
- **Cursor 3** (`/best-of-n`, worktrees): later, for risky lanes.
- **Composio Agent Orchestrator** ([GitHub](https://github.com/fumb13s/agent-orchestrator)):
  "notify only when judgment is needed", revive crashed sessions. Borrow: interruption policy, resume.
- **opentree** ([pkg](https://pkg.go.dev/github.com/axelgar/opentree@v1.1.0)): structured
  agent protocol (ACP), answer permission prompts from the list. Borrow: never scrape the terminal; use RPC events.
- **Taskplane** ([npm](https://www.npmjs.com/package/taskplane/v/0.5.8)): a **Pi package**
  with waves/lanes, `STATUS.md` memory, checkpoint commit per checkbox, cross-model review,
  web dashboard, worktrees + tmux. Evaluated in W0 (adopt / borrow / build).

Our edge: planning discipline (ownership, frozen interfaces, handoffs), preflight against
repo guardrails, per-lane micro-VM isolation, all inside Pi's TUI.

## Target experience (when finished)

```
① plan     chat → agent writes docs/plans/<name>.md in the lanes format (prompt template)
② check    /lanes check   ownership overlaps · hook dry-run · ONE approval sheet
③ go       /lanes go W1 … /lanes go W2   clones + hooks + one background `pi --mode rpc` per lane
④ watch    Board: A ▰▰▰▱ running · B STALLED read 10m · D NEEDS YOU (1) · footer "lanes 2/4 · 1 needs you"
           Inbox: "approve 7 new files?" [this lane | all lanes] · peek · steer (s) · take over (t)
⑤ merge    /lanes merge   gate: all lanes proven done → merge --no-ff · union allowlist · tests · Handoff checklist
⑥ host     host checklist (deploy, real keys, visual review)
⑦ wrap     /lanes clean · auto retro (optional Hawk post)
```

```
HOST ─ conductor pi (main checkout) ── lanes extension
        ├─ core.mjs      plan parser · status model · preflight · evidence · merge · broadcast
        ├─ runner.ts     backends: rpc (spawn `pi --mode rpc` per clone) | observe (tail session JSONL)
        │                 watchdog · inbox queue · steer/abort · take over
        ├─ board.ts      full-screen panel (panel.ts + ornament.ts), inbox view
        └─ index.ts      /lanes commands · footer status · notify:attention
             │ stdin: prompt/steer/ui_response      ▲ stdout: events · extension_ui_request · lane_report
             ▼                                      │
        lane pi (.lanes/lane-x clone, own Gondolin VM) ── lane-agent.ts
              lane_report tool · inbox injection · ownership guard · done gate
```

## Hard rules (all agents)

1. **Public Pi extension API only** (as in `VISUAL-PLAN.md` rule 1). If something needs
   internals, stop and ask.
2. **Never block Pi.** Spawning, scanning and git work run async with timeouts; nothing
   on the factory path (start resources at `session_start`/command time, clean up on
   `session_shutdown`).
3. **Use `shared/panel.ts` and `shared/ornament.ts`** for all UI. Their interfaces are
   not changed by lanes; local helpers go in Handoff.
4. **`extensions/lanes/core.mjs` is frozen after Wave 1.** Lanes needing more write a
   local helper and record it in Handoff.
5. **Branches:** never work on `main`. Waves 0/1/3 use `lanes-dev`; lanes use `lanes/lane-x`.
6. **Commits:** local commits on `lanes-dev` and `lanes/*` only if the line below says APPROVED.
   Never push, never merge into `main` without a separate explicit request.
   - Local commits on lanes branches: **NOT YET APPROVED** (W0 asks the user).
7. **Checkpoint commits:** once approved, commit after each finished task box
   (`lane X: <task>`), not only at the end. Progress is visible in git and nothing is lost.
8. **Don't deploy from lanes.** Only Wave 3 runs `./setup.sh` (on the host).
9. **Publication files (replaces old rule 10).** A lane **approves its own new files**
   in `.gitignore` and `public-files.json` (pure additions, keep sorted near related
   entries) so the pre-commit hook passes. Wave 3 resolves these as unions. Lanes still
   never edit `README.md`, `resources.json`, `AGENTS.md`, `shared/panel.ts`,
   `shared/ornament.ts` or `core.mjs`.
10. **Stall protocol.** Don't `read` image files inside Gondolin (hung today); check
    visuals as text/ANSI snapshots. Give long commands a `timeout`. If one step is stuck
    > 5 min, abort it, write `**Blocked:** <why>` in your section and move to the next
    task.
11. **Inbox.** If `.lane-inbox.md` exists in your clone root, read it at the start of
    each task and before claiming done; acknowledge each item in your Handoff.
    (It is untracked; the deny-all `.gitignore` keeps it out of commits.)

## Process v2 (manual now → automated later)

| Convention we follow manually in this project | Becomes |
|---|---|
| W0 approval sheet recorded in this file | `/lanes check` approval sheet |
| W0 hook dry-run in a scratch clone | preflight check in `core.mjs` |
| `launch wave 2`: conductor creates clones, prints one command per lane | `/lanes go` spawns RPC lanes |
| Lanes edit only their section; conductor's `plan status` reads every clone | `lane_report` tool → canonical `.lanes/status.json` |
| `verify lane X` evidence checklist | done gate (`core.verifyLane`) |
| Conductor appends to `.lanes/lane-x/.lane-inbox.md` | `lane_broadcast` / RPC steer |
| Stall protocol (rule 10) | watchdog |
| Host checklist (below) | `/lanes` review step |
| Session analysis by hand (today) | auto retro |

After Wave 1, the conductor switches from hand-written steps to `node scripts/lanes.mjs …`
for `status`, `init`, `broadcast`, `verify` and `merge`, so the core gets used for real
before the UI exists.

## Plan format (this file uses it)

One `lanes-plan` block per plan and one `lane` block per section, both JSON in fenced
code blocks. A human-readable **Status** line, **Tasks** checkboxes and a **Handoff**
subsection follow each `lane` block. The parser reads:

- `lanes-plan`: `name`, `base` branch, `clonesDir`, `unionFiles`, `test` command,
  `knownFailures`, `laneFlags`, `approvals`.
- `lane`: `id`, `wave`, `title`, `branch`, `runsIn` (`main`|`clone`), `owns` (globs),
  `requires` (ids).
- `**Status:** todo | running | blocked | done | parked`, optional `**Blocked:** …`.
- `- [ ]` / `- [x]` under **Tasks**; text under **Handoff:**.

```lanes-plan
{
  "name": "lanes",
  "base": "lanes-dev",
  "clonesDir": ".lanes",
  "unionFiles": [".gitignore", "public-files.json"],
  "test": "cd extensions && PI_NODE_MODULES=/tmp/pi/node_modules PI_TEST_INSTALL=/tmp/piinst node --test tests/*.test.mjs extensions-manager/*.test.mjs",
  "knownFailures": ["deletion-gate.test.mjs (Gondolin node_modules missing)"],
  "laneFlags": "--perms-allow=commits,deletions,dangerous-shell,time-limit",
  "approvals": { "localCommits": false, "push": false, "deploy": "wave-3-host-only" }
}
```

**Test setup inside Gondolin** (from `VISUAL-PLAN.md`): `mkdir -p /tmp/pi && cd /tmp/pi &&
npm init -y && npm i --prefer-offline @earendil-works/pi-coding-agent@1.5.2 jiti`, then a fake
install: `mkdir -p /tmp/piinst/releases/1.5.2 && echo 1.5.2 > /tmp/piinst/current-version &&
ln -s /tmp/pi/node_modules /tmp/piinst/releases/1.5.2/node_modules`.

## Wave 0: Preflight and spikes

```lane
{ "id": "W0", "wave": 0, "title": "Preflight and spikes", "branch": "lanes-dev", "runsIn": "main",
  "owns": ["docs/plans/LANES-PLAN.md", ".gitignore", "public-files.json", "README.md"], "requires": [] }
```

**Status:** todo · **Runs in:** main checkout (conductor, with the user)

**Prerequisites:** none.

**Tasks**
- [ ] **Approval sheet** (ask once with the questionnaire, record answers here and in `approvals`):
  local commits on `lanes-dev`/`lanes/*` (rule 6); lane flags (`laneFlags`); time limit off for lanes;
  max parallel lanes / Gondolin VMs (default 4).
- [ ] Create branch `lanes-dev` from `main` (this plan, its approvals and the README layout line
  are already committed on `main`; clones only get committed files). Add the `AGENTS.md`
  pointer ("`do wave N` / `do lane X` / `plan status` / `broadcast:` → `docs/plans/LANES-PLAN.md`")
  — `AGENTS.md` is protected config, so ask the user to approve that edit.
- [ ] **Hook dry-run:** `git clone -q -b lanes-dev . /tmp/lanes-dry && cd /tmp/lanes-dry &&
  git config core.hooksPath .githooks`, add a dummy new file + its approvals (rule 9), commit,
  confirm the hooks pass, then delete the clone. Record the result.
- [ ] **Decision gate: Taskplane** (≤ 30 min, read-only: README/docs, optional scratch install in
  `/tmp`). Answer: does it work with clones instead of worktrees (Gondolin mount), without tmux,
  with a TUI board, with our approval rules? Record **adopt / borrow format / build** with reasons.
  Default if unclear: build, borrowing ideas.
- [ ] **API spikes** (record in [API findings](#api-findings)), using the installed Pi docs/examples:
  1. Extension spawns `pi --mode rpc --session-id <id>` with `cwd` = a clone: does the child's
     Gondolin VM boot and mount the clone? (`extensions/gondolin`, `start-guard.ts`,
     `session-time-limit.ts` in RPC mode.)
  2. Child permission gates/questionnaire arrive as `extension_ui_request` and accept an
     `extension_ui_response` (gate cards fall back to `select` when `ctx.mode !== "tui"`).
  3. Session file path from `--session-id` (for observe backend + take-over via `pi --session`).
  4. Conductor's Gondolin bash can read `.lanes/*` (inside the main mount).
  5. Footer: does `status-footer.ts` show `ctx.ui.setStatus` keys? Otherwise use `setWidget`.
  6. Optional: opening a Ghostty tab from the host for take-over (`open -na Ghostty --args …`);
     fallback: copy command + notify.
  7. Memory/boot cost of 4 concurrent lane VMs (rough numbers).
- [ ] Note related local-only `docs/DASHBOARD-PLAN.md` (cross-session activity dashboard): decide
  whether the lanes board shares its live-snapshot idea or stays separate. Default: separate,
  lanes reads session events directly.
- [ ] Commit; update status. Next: `do wave 1`.

**Handoff:** _(empty)_

## API findings

_(Wave 0 fills this in.)_ Known so far (Pi 1.5.2 docs):
- `pi.exec(cmd, args, {cwd, signal, timeout})` exists, but for long-lived children use
  `node:child_process` `spawn` like `examples/extensions/subagent/index.ts`.
- RPC: `prompt` (with `streamingBehavior: "steer"`), `steer`, `follow_up`, `abort`,
  `get_state`, `get_messages` (`docs/rpc-commands.md`).
- RPC extension UI: dialogs (`select/confirm/input/editor`) round-trip; `ctx.ui.custom()`
  returns `undefined`; `setFooter/setHeader/setWorkingIndicator` are no-ops
  (`docs/rpc-extension-ui.md`).
- `pi.events` bus exists; `notify.ts` chimes on `notify:attention`.
- Extensions run on the host; only tools run inside Gondolin.

## Wave 1: Core

```lane
{ "id": "W1", "wave": 1, "title": "Core library + CLI", "branch": "lanes-dev", "runsIn": "main",
  "owns": ["extensions/lanes/core.mjs", "extensions/lanes/types.d.ts", "scripts/lanes.mjs",
           "extensions/tests/lanes-core.test.mjs", "extensions/tests/fixtures/lanes/**",
           "docs/plans/LANES-PLAN.md", ".gitignore", "public-files.json"],
  "requires": ["W0"] }
```

**Status:** todo · **Runs in:** main checkout

**Prerequisites:** W0 done; local commits approved.

`core.mjs` is dependency-free ESM (runs under plain `node`, inside Gondolin, in tests,
and is imported by the extension). Document its interface at the top; freeze it at the end.

**Tasks**
- [ ] `parsePlan(markdown)` → `{ plan, sections[] }` (the format above; tolerant of prose;
  errors with line numbers). Fixture: this file.
- [ ] Status model: `LaneState = todo|starting|running|needs-you|stalled|blocked|done|parked|error`,
  `deriveStatus(section, gitFacts, events?)`; `status.json` read/write (`.lanes/status.json`).
- [ ] `preflight(plan, repo)`: ownership overlaps/gaps (glob match), unknown `requires`,
  wave order, files lanes must not touch, **hook dry-run** in a temp clone, approvals list.
- [ ] Workspace ops: `initClones(plan, wave)` (clone from `base`, branch, `core.hooksPath`),
  `cleanClones()` (refuses if a clone is dirty or has unmerged commits).
- [ ] `verifyLane(plan, id)`: the [evidence checklist](#definition-of-done-evidence) →
  `{ ok, failures[] }` (runs tests only when asked: `--tests`).
- [ ] `broadcast(plan, text, lanes?)`: append timestamped item to each clone's `.lane-inbox.md`.
- [ ] `mergeWave(plan, wave)`: per lane `git fetch <clone> <branch>` + `merge --no-ff`; auto-union
  `unionFiles` (keep both sides, dedupe, keep JSON valid/sorted); stop on any other conflict with a summary.
- [ ] `handoffs(plan)`: collect every lane's Handoff into one checklist.
- [ ] `scripts/lanes.mjs <status|check|init|verify|broadcast|merge|handoffs|clean> [--plan path]`
  with readable text output (the conductor uses it from Wave 2 on).
- [ ] Shared types for later lanes in `types.d.ts`: `LaneRuntime` (what the board consumes:
  lanes, events, inbox items, actions), `InboxItem`, `LaneEvent`. A/B/C/D code against these.
- [ ] Tests + fixtures (plans with overlaps, bad JSON, union conflicts in a temp repo).
- [ ] Approve new files; freeze interface; commit. Then `launch wave 2`.

**Handoff:** _(empty)_

## Launching lanes

Conductor, main checkout, after W1 (manual steps until `scripts/lanes.mjs init` exists):

```sh
node scripts/lanes.mjs init --wave 2      # or by hand:
# for l in a b c d; do git clone -q -b lanes-dev . .lanes/lane-$l
#   git -C .lanes/lane-$l switch -c lanes/lane-$l
#   git -C .lanes/lane-$l config core.hooksPath .githooks; done
```

Then print one line per lane for the user (Ghostty tab each):

```sh
cd ~/Development/pi-agent-config/.lanes/lane-a && pi --perms-allow=commits,deletions,dangerous-shell,time-limit "do lane A"
```

## Wave 2: Lanes

**Prerequisites for every lane:** W1 `done`; you are in `.lanes/lane-x` on `lanes/lane-x`.
**Done when:** the [evidence checklist](#definition-of-done-evidence) passes.
Code against `types.d.ts` + mocks, never against another lane's unfinished file.

### Lane A: Runner

```lane
{ "id": "A", "wave": 2, "title": "Runner, watchdog, inbox", "branch": "lanes/lane-a", "runsIn": "clone",
  "owns": ["extensions/lanes/runner.ts", "extensions/tests/lanes-runner.test.mjs",
           "extensions/tests/fixtures/lanes-runner/**"], "requires": ["W1"] }
```

**Status:** todo
- [ ] `createRunner(plan, opts): LaneRuntime` with two backends:
  **rpc** (spawn `pi --mode rpc --session-id lanes-<plan>-<id> <laneFlags>` in the clone; JSONL framing;
  prompt `do lane X`; map events → `LaneEvent`) and **observe** (tail the lane's session JSONL
  for user-started tabs; read-only).
- [ ] State machine per lane from events: running / idle / needs-you / done / error; cost,
  tokens, current tool, last activity, tasks from `lane_report`.
- [ ] **Watchdog:** `stalled` when no events for `stallMinutes` (default 4) while running, or one
  tool running > `toolMinutes` (default 6). Actions: nudge (steer), abort tool, take over.
- [ ] **Inbox:** queue `extension_ui_request` dialogs per lane; respond; group identical
  requests (method + title + options) for "apply to all lanes"; honour dialog timeouts.
- [ ] Actions: `prompt`, `steer`, `abort`, `stop` (graceful shutdown), `takeOver` (stop child,
  return `cd <clone> && pi --session <id>`), concurrency cap, cleanup on `session_shutdown`.
- [ ] Tests with a fake child process (scripted JSONL), no real Pi needed.

**Handoff:** _(empty)_

### Lane B: Board UI

```lane
{ "id": "B", "wave": 2, "title": "Board panel + inbox view", "branch": "lanes/lane-b", "runsIn": "clone",
  "owns": ["extensions/lanes/board.ts", "extensions/tests/lanes-board.test.mjs",
           "extensions/tests/visual-lanes.test.mjs", "extensions/tests/visual-lanes-fixtures.mjs",
           "extensions/tests/__snapshots__/lanes-*.txt"], "requires": ["W1"] }
```

**Status:** todo
- [ ] `openBoard(ctx, runtime: LaneRuntime)` full-screen via `panelScreen`/`panelOverlay`,
  gradient frame + notched tab `LANES · <plan>`.
- [ ] List: wave headers; one row per lane: state chip (`running`, `NEEDS YOU`, `STALLED`,
  `blocked`, `done ✓`), stepped task bar `▰▰▰▱`, current tool, elapsed, cost sparkline,
  red marker for writes outside `owns`. Sort: needs-you → stalled → running → rest.
- [ ] Detail pane: live transcript tail (last turns, tool calls), tasks, Handoff preview,
  evidence result.
- [ ] Inbox view (`i` or a pinned top section): items with lane, question, options;
  Enter answers; `A` answers all grouped duplicates.
- [ ] Keys: ↑↓ select, Enter/→ detail, `s` steer (inline input), `n` nudge, `x` abort, `t` take over,
  `v` verify, `/` search, Esc/`q` close (collapse motion). Follow the panel design contract.
- [ ] Snapshots at 60/120/180 with a mock runtime (all states, inbox with a grouped item);
  preview fixture registered like the lane fixtures in `scripts/visual-preview.mjs` (Wave 3 wires it).

**Handoff:** _(empty)_

### Lane C: Lane-side agent kit

```lane
{ "id": "C", "wave": 2, "title": "lane_report, inbox injection, ownership guard, done gate",
  "branch": "lanes/lane-c", "runsIn": "clone",
  "owns": ["extensions/lanes/lane-agent.ts", "extensions/tests/lanes-agent.test.mjs"], "requires": ["W1"] }
```

**Status:** todo
- [ ] Activates only inside a lane (env `PI_LANE_ID` set by the runner, or cwd matches
  `<clonesDir>/lane-x` with a plan section); otherwise registers nothing.
- [ ] System prompt section: lane id, owns, rules 6–11, evidence checklist.
- [ ] Tool `lane_report({ state, tasksDone, tasksTotal, note, blocked?, handoff? })`; the result
  shows in the event stream / session JSONL (that's how the conductor learns status).
- [ ] **Done gate:** `lane_report({state:"done"})` runs `core.verifyLane`; on failure it returns the
  failures and keeps the state `running`.
- [ ] **Inbox injection:** watch `.lane-inbox.md`; on `turn_start`, add new items as a message
  ("Broadcast from conductor: …") once each.
- [ ] **Ownership guard:** `tool_call` hook for `edit`/`write` outside `owns` (and the protected list
  in rule 9): block with a clear reason and the escape hatch ("record it in Handoff, or ask").
- [ ] `lane_broadcast({ text })` (lane → conductor → other lanes): in rpc mode an event the runner
  relays; in observe mode appended to `.lanes/broadcasts.jsonl` via the host extension.
- [ ] Tests with a fake `pi`/`ctx`.

**Handoff:** _(empty)_

### Lane D: Commands, planning prompt, footer, retro

```lane
{ "id": "D", "wave": 2, "title": "/lanes commands, plan prompt, footer, retro",
  "branch": "lanes/lane-d", "runsIn": "clone",
  "owns": ["extensions/lanes/index.ts", "extensions/lanes/retro.ts", "prompts/lanes-plan.md",
           "extensions/tests/lanes-commands.test.mjs"], "requires": ["W1"] }
```

**Status:** todo
- [ ] `/lanes` with subcommands and autocompletion: `check`, `go <wave>`, `board` (default),
  `status`, `broadcast <text>`, `verify <id>`, `merge <wave>`, `handoffs`, `clean`, `retro`.
  Plan discovery: `docs/plans/*.md` containing a `lanes-plan` block; picker if several.
- [ ] `check` → approval sheet via questionnaire; writes answers to the plan's `approvals`.
- [ ] Wave gates: `go W2` refuses until W1 is proven done (shows why); `merge` refuses until every
  lane in the wave passes `verifyLane` or is `parked`.
- [ ] Footer status `lanes ▰▰▱▱ 2/4 · 1 needs you` (per W0 finding #5); emit `notify:attention`
  when an inbox item or stall appears.
- [ ] `prompts/lanes-plan.md`: turns a planning discussion into a plan in this format (goal, UX
  principles, rules, approvals, waves, owns, tasks, host checklist).
- [ ] `retro.ts`: from the plan + lane session files: timeline, cost per section, stalls,
  repeated questions, conflicts; Markdown output (optionally offer a Hawk note, never auto-post).
- [ ] Wire against `types.d.ts` with a mock runtime; `openBoard`/`createRunner` imported lazily so
  Wave 3 connects the real ones.
- [ ] Tests for parsing args, gates and retro on a fixture session.

**Handoff:** _(empty)_

## Conductor: plan status

Read-only, main checkout. Until W1: for each `.lanes/lane-x`, read its section of this file,
`git -C .lanes/lane-x log --oneline lanes-dev..HEAD`, `git status --porcelain`, inbox acks.
After W1: `node scripts/lanes.mjs status`. Output one table: lane · state · tasks · last commit
· blocked · needs-you · inbox acks, then the next step ("all lanes done → `do wave 3`").

## Conductor: broadcast

`broadcast: <text>` → append `- [<time>] <text>` to `.lanes/lane-*/.lane-inbox.md` for running
lanes (after W1: `node scripts/lanes.mjs broadcast "<text>"`). Use it for cross-lane discoveries
(e.g. "`cached()` keys on a Proxy; use `theme.colors`").

## Definition of done (evidence)

A section is `done` only when all of these hold (checked by `verify lane X`, later the done gate):
1. Every task box ticked, or the section is `parked` by the user with a reason.
2. `git status --porcelain` is clean and the lane branch has ≥ 1 commit beyond `lanes-dev`.
3. `test` passes except `knownFailures`.
4. `python3 scripts/check-public.py` passes.
5. Handoff lists: new files, files touched outside `owns`, local helpers, follow-ups, inbox acks.
6. No `**Blocked:**` line left open.

## Wave 3: Integration and first live run

```lane
{ "id": "W3", "wave": 3, "title": "Integrate, deploy, live run", "branch": "lanes-dev", "runsIn": "main",
  "owns": ["**"], "requires": ["A", "B", "C", "D"] }
```

**Status:** todo · **Prerequisites:** every lane proven done (`verify lane X`) or parked.
- [ ] `node scripts/lanes.mjs merge --wave 2` (union files auto-resolved); fix anything else by hand.
- [ ] Apply Handoffs (`lanes.mjs handoffs`); wire `index.ts` to the real runner + board.
- [ ] `resources.json` (+ `extensions/lanes`, `prompts/lanes-plan.md`), README extensions table +
  layout, `which-key.ts` entry for `/lanes` (suggest `w`), preview fixture in `scripts/visual-preview.mjs`.
- [ ] Full tests + `check-public.py`; commit.
- [ ] **Host checklist** (on the Mac; the VM can't do these): `./setup.sh preview` → `apply`; `/reload`;
  board renders in Ghostty; which-key key works; take-over opens a tab or copies the command.
- [ ] **First live run:** `docs/plans/examples/lanes-demo.md`, a 1 + 2 lane toy plan (e.g. two small
  doc edits in a scratch repo under `/tmp`). Run `/lanes check` → `go` → board → inbox → `merge`.
  Note every friction point.
- [ ] `/lanes retro` on this project; paste the summary in the Progress log. Merge to `main` only on request.

**Handoff:** _(empty)_

## Later (not in this plan)

- `/best-of-n` for risky lanes (several models, pick a winner).
- Cross-model reviewer lane before merge (Taskplane-style).
- Resume crashed lanes from `--session-id`; checkpoint-based retry.
- Shared live-activity layer with `docs/DASHBOARD-PLAN.md`.
- Gondolin `deletion-gate.ts`/`credentials.ts` adopting `askGate` (leftover from the visual plan).

## Decisions

- Build inside Pi's TUI on the existing panel/ornament kit; no web dashboard.
- Full clones, not worktrees (Gondolin mounts only the start folder).
- Two runner backends (rpc, observe) so the board works even if RPC children hit a blocker.
- Lanes approve their own publication entries; union conflicts are expected and automated.
- Status comes from `lane_report` events; the plan's prose sections stay the human record.

## Open questions

- Taskplane: adopt / borrow / build (W0 gate).
- Can each RPC child boot its own Gondolin VM cleanly, and how many at once (W0 spike 1, 7)?
- Take-over: open a Ghostty tab programmatically, or copy the command (W0 spike 6)?

## Progress log

- 2026-11-22: plan created from the visual-refresh retro, the `/lanes` proposal and the
  comparison with current tools. Nothing implemented.
