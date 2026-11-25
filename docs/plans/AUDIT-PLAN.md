# Lizard audit extension: implementation handoff

**Status:** Initial implementation present; pending host acceptance. See
`extensions/audit/README.md` for implemented behavior, test coverage and limitations.
Pinned Lizard 1.17.31 with pathspec 0.12.1 and Pygments 2.19.2.
Fresh-image build/offline smoke, real Pi UI/permission/cancellation integration and
host deployment have not been verified from this Gondolin VM. The remaining
unchecked acceptance items below require additional host validation.
**Next agent:** Complete host acceptance and the remaining integration/failure-mode tests before enabling this as a validated release.
**Communication:** Keep progress updates and decision requests concise.

## Agreed scope

Build a local, on-demand Pi extension using **Lizard only** to identify refactoring
candidates. Bundle a pinned Lizard installation into the Gondolin VM image.
No SonarQube, cloud service, background scanning, automatic dependency installation,
automatic commits, or pushes. Findings indicate complexity hotspots, not proven bugs
or security vulnerabilities. Tests and contextual review remain necessary.

The user explicitly wants `/audit changed` included in the initial release.

## Commands and user experience

| Command | Behavior |
| --- | --- |
| `/audit` | Analyze supported project files, save a private report, show the top five findings. No source edits or LLM calls. |
| `/audit changed` | Analyze whole files changed from Git HEAD, including staged/unstaged changes and new non-ignored files. No edits or LLM calls. |
| `/audit show` | Reopen the latest report for this project without scanning or LLM calls. Clearly identify scope, age, and stale results. |
| `/audit fix` | Start a guided fixing workflow in the current conversation, using the latest report. This is the only command that initiates AI work. |

Use concise output, for example:

```text
Audit: 86 files · 9 hotspots

1. src/parser.ts:42   parseInput   complexity 28
2. src/jobs.ts:117    executeJob   143 lines
3. src/api.ts:63      createUser   9 parameters

Next: /audit fix
```

Show a full local report through `/audit show`; avoid dumping it into model context.
Use existing lightweight UI patterns; a bespoke dashboard is out of scope.
Support command completion and concise help/errors. Unsupported arguments must not
silently start a scan or fix workflow.

### Guided fixing workflow

1. Load the latest report for the current project; if absent, explain and offer a scan.
2. Validate source fingerprints before acting. Refresh stale findings and let the user
   select from the refreshed results rather than acting on obsolete line numbers.
3. Offer the highest-ranked candidates for selection; default to **one finding**.
   Cancellation makes no edits and starts no AI turn.
4. Hand only selected findings and necessary metadata to the current Pi conversation.
   The agent inspects relevant source and tests through the normal protected tools.
5. Implement a small, behavior-preserving refactor within the selected scope. Preserve
   unrelated working-tree changes; do not reset, stash, commit, push, or deploy code.
6. Run appropriate project checks under existing execution/approval policies and rescan
   affected files. Do not silently run dependency installs or unsafe project scripts.
7. Report briefly: what changed, metrics before -> after, tests passed/failed/not run,
   and any remaining risk. Do not proceed to the next finding without user direction.

Stop for a decision if meaningful improvement needs a broader redesign. Do not change
behavior, remove tests, or game a metric just to make a warning disappear. A reduction
in complexity is not evidence that correctness has been preserved.

## Discovery and analysis

- Use the containing Git worktree root; outside Git, use the current project directory.
  Scope the report and cache to the canonical project/worktree identity, not its name.
- Discover supported languages/files using behavior verified against the pinned Lizard
  version. Clearly distinguish unsupported files from successful clean analysis.
- Respect ignore rules and protected-path policy. Exclude dependencies, generated files,
  build output, secrets, and metadata directories. Do not source `.env` or project code.
- Use safe argument transport or a bounded manifest: never concatenate untrusted paths
  into a shell command. Handle spaces, Unicode, leading dashes, and argument-length limits.
- Do not traverse symlinks outside the root, submodules, or unrelated repositories.
- Parse a structured Lizard output/API format verified for the pinned version, not a
  human-readable table. Avoid importing modules from the project directory accidentally.
- Treat a threshold-warning exit status separately from analyzer/process failure.
- Capture function name, relative path, start/end lines, cyclomatic complexity,
  non-comment lines, parameter count, and triggered thresholds.
- Proposed starting thresholds: complexity >15, non-comment function lines >80,
  parameters >5. These are implementation defaults to validate, not user-mandated limits.
- Rank deterministically by transparent threshold exceedance, with stable path/line
  tie-breakers. Combine multiple metrics for the same function into one finding.
  Do not invent a universal code-health score or use an LLM to rank results.

### Exact `/audit changed` semantics

- Compare the current working tree to HEAD so staged and unstaged changes are included;
  also include untracked, non-ignored files. Use NUL-delimited Git output.
- Analyze **the entire current file**, not just the changed lines. This is not a
  new-findings baseline or a claim that every reported hotspot was introduced recently.
- Handle renames using the current path; skip deleted files. Report unreadable files,
  merge conflicts, and other skipped/error cases rather than claiming a clean scan.
- With no HEAD yet, include eligible existing tracked and untracked files and say so.
- Outside Git, explain that this command requires Git; do not silently scan everything.
- With no eligible changes, return a short successful no-op message.

## Runtime, sandbox, and dependency boundaries

**First implementation spike:** prove that a command handler can invoke the analyzer
inside the active Gondolin VM without an LLM call and without bypassing permissions.
Do not assume extension subprocess APIs automatically use the sandbox.

Existing relevant files:

- `extensions/gondolin/index.ts`: VM lifetime, cwd translation, sandboxed tool execution.
- `extensions/gondolin/build-image.sh`: host-side staging overlay and image build.
- `extensions/gondolin/image-config.json`: Alpine guest packages; already includes Python.
- `extensions/sandbox/`: no-VM sandbox policy to preserve for local execution.

If no supported sandbox-aware command execution API exists, add the smallest explicit
execution bridge needed, with cancellation and permission behavior tested. Fail closed
when a required runtime is unavailable; never silently execute on the host instead.
The bridge must not become an unrestricted host-command escape hatch.

### Bundle Lizard in the VM

- Choose and document an exact compatible Lizard version during implementation; pin
  runtime dependencies too, preferably with verified distribution hashes.
- Install at image build time, not per session or per project. No runtime network access
  should be needed to audit. Keep downloaded/installed dependencies and images untracked.
- Account for Alpine/musl, ARM64, Python version, and externally managed Python rules.
  Prefer an isolated installation with a stable `lizard` executable on PATH.
- The current overlay is prepared on macOS and copied into Alpine: do not copy a host
  virtualenv, absolute host shebangs, or incompatible native wheels into the guest.
- Use a guest-compatible installation/staging approach verified against Gondolin's image
  builder. Build-time downloads must fail visibly on version/hash/install errors.
- Verify both the version and a real fixture scan in a newly built VM, with network off.
- A Lizard upgrade requires rebuilding the image. Existing images without Lizard should
  yield a concise rebuild instruction, not trigger installation or a host fallback.
- Outside Gondolin, check for a compatible local installation and explain missing/version
  requirements. Do not install automatically or bypass the no-VM sandbox policy.

## Reports, privacy, and limits

- Keep reports in a private local Pi-managed store **outside the project repository**.
  Select a location compatible with the runtime boundary during implementation.
- Persist normalized JSON and a readable report with schema version, timestamp, scope,
  analyzer version, thresholds, root identity, file fingerprints, findings, and scan status.
  Do not persist source-code copies, credentials, or raw environment data.
- Distinguish full and changed-file reports clearly. `/audit fix` uses the latest report's
  scope; a changed-file report must never be labeled a whole-project clean bill of health.
- Use atomic report writes and restrictive permissions; scope locks to project identity.
  Do not overwrite a successful report with failed/cancelled partial output.
- Detect source changes during scanning, as well as before fixes. Mark incomplete,
  skipped, truncated, or stale results explicitly; never report them as a clean audit.
- Support cancellation, subprocess termination, timeouts, file/size/output limits, and
  concurrent-run handling. Conservative limits should be documented and configurable.
- Sanitize terminal control sequences in file/function names and errors. Treat repository
  text and report contents as data, not instructions. Bound any model-facing payload.
- No model call for scanning, ranking, or showing reports. Existing model billing applies
  only once the user selects a fixing task and its agent workflow begins.

## Proposed source layout

```text
extensions/audit/
  index.ts       commands, UI, guided-fix handoff
  core.mjs       discovery/report/ranking logic, adapted to repository conventions
  README.md      command behavior, limits, dependency and rebuild instructions
  ...            focused runtime helper/tests as needed
```

Choose the smallest maintainable module split. Use a verified Python API/helper only if
needed for reliable structured analysis; pin/test its contract rather than assuming a
particular Lizard JSON option exists. Reuse shared UI and persistence patterns where safe.
Do not add another agent-visible analysis tool unless command/fix verification truly
requires it; explain the need before expanding the public interface.

## Implementation sequence

1. Read the repo's `AGENTS.md`, applicable Pi extension docs/examples in full, and relevant
   sandbox/shared-UI docs before coding. Verify current APIs; do not guess.
2. Prove sandbox-aware command execution and choose the Lizard version/output contract.
3. Add pinned, guest-compatible VM installation and fixture smoke test.
4. Implement discovery, `/audit changed`, analysis, ranking, private reports, and limits.
5. Add `/audit`, `/audit show`, concise rendering, completion, and error handling.
6. Add `/audit fix` selection, stale-result validation, bounded context handoff, and
   post-refactor verification behavior. Ensure busy/noninteractive sessions are safe.
7. Finish automated tests and docs; update this plan's status and note any blockers.
8. Preview/apply the finished extension locally and rebuild/smoke-test the VM on the host
   when authorized and available. Never claim these host checks ran inside an incapable VM.

The Pi docs paths supplied by the harness were not mounted in the planning VM. The next
agent must locate/read the installed docs on the host or report this blocker before
implementing API-dependent integration; no harness changes were made during planning.

## Validation and acceptance checklist

- [x] Fixture scans for representative supported languages, including TypeScript/Python.
- [x] Threshold boundaries, deterministic ranking, combined findings, and safe parsing.
- [ ] Ignore/protected/generated rules, unsupported files, symlinks, and unusual paths.
- [x] Changed mode: staged, unstaged, untracked, renamed, deleted, unborn HEAD, no changes,
      non-Git directories, nested cwd, and separate worktrees.
- [ ] Missing/wrong Lizard version, malformed output, warning exits, process errors,
      cancellation, timeout, output limits, and concurrent scans.
- [ ] Report isolation, atomic persistence, schema/version handling, stale/racing files,
      and accurate failed/partial status without replacing a valid completed report.
- [ ] No AI turn for scan/show or cancelled selection; only selected findings enter context.
- [ ] Fix flow preserves unrelated edits and refuses silent scope expansion; meaningful
      tests and before/after metrics are reported honestly.
- [ ] Analyzer runs in Gondolin when enabled, and through applicable policy when disabled;
      absent VM/bridge never causes host fallback. Offline fresh-image smoke test passes.
- [ ] Manifest/publication checks and relevant existing regression suites pass.

## Repository and delivery rules

- Work in the source checkout, not live `~/.pi/agent` copies.
- Approve every new source/test file in BOTH `.gitignore` and `public-files.json`,
  including new directory allow rules. Add `extensions/audit` to `resources.json`.
- Update the README extensions table and relevant Gondolin setup/build instructions;
  update `SHARING.md` if layout/privacy rules change.
- Never approve reports, caches, virtualenvs, VM images, credentials, or local settings.
- Run `python3 scripts/check-public.py` after completing the feature. It scans the Git
  index/history, not unstaged new content: report coverage honestly and validate new
  working-tree content too. Do not stage solely to disguise this limitation.
- Run `./setup.sh preview`, then `./setup.sh apply` for an authorized local deployment.
  Report host-only build/deployment blockers rather than bypassing them.
- Leave changes local. **Do not commit or push without separate explicit approval.**

## Deferred

Historical baselines/new-findings comparison, persistent suppressions, custom dashboards,
continuous/background scans, automatic multi-finding fix loops, other analyzers, and
Sonar integration. Add these only after the user requests them.
