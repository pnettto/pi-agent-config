# On-demand Lizard audit

`/audit help` shows a brief command manual without scanning or starting AI work.

`/audit` scans supported project files; `/audit changed` scans **whole current files**
changed against HEAD, including staged, unstaged and non-ignored untracked files.
Renames use current paths; deleted files are skipped. Unborn repositories include
eligible tracked/untracked files. Changed mode requires Git. Neither command edits
source or calls a model. Unsupported arguments only show help.

`/audit show` displays the latest report (including explicitly partial attempts) in the existing shared text
viewer, with scope, age and fingerprint freshness; it never injects the report into
model context. `/audit fix` validates freshness, refreshes stale reports and offers
up to ten ranked findings. Select **one** to start AI work in the current conversation.
Escape cancels selection without an AI turn. The handoff requires protected-tool
inspection, a small behavior-preserving refactor, preserved unrelated edits, approved
checks, before/after metrics and an honest test/risk summary. Broader redesign needs
a user decision. No commits, pushes, deployments, dependency installs or next-finding
loop are authorized. After the agent settles, one non-AI affected-file rescan reports
metrics in the UI. A renamed/split/ambiguous function is not assigned fabricated metrics.
Busy and noninteractive sessions refuse work. `/audit cancel` aborts an active scan;
Escape also cancels ordinary TUI scans. Shutdown aborts workers.

## Runtime and dependencies

Pi 1.6.0's `pi.exec` is host execution, **not** a sandbox transport. A fixed-purpose
`audit:runtime:v1` event bridge runs the trusted worker through the **active** Gondolin
VM. It accepts only identity/scan/snapshot requests, not commands, scripts or environment
variables. No active VM/bridge means failure, never host fallback. With `--no-vm`,
the sandbox extension runs the same worker under its active Seatbelt rules/grants;
only an explicit additional `--no-sandbox` permits unsandboxed local analysis.

Pinned: **Lizard 1.17.31**, **pathspec 0.12.1**, **Pygments 2.19.2**. The build-time
`extensions/gondolin/stage-lizard.py` downloads universal pure-Python wheels from PyPI,
verifies pinned SHA-256 hashes and extracts into `/opt/pi-audit`. No host virtualenv,
native wheel, absolute host shebang or runtime network installation is used. Python
runs with `-I` so project modules/PYTHONPATH cannot shadow dependencies. The stable
image executable is `/usr/local/bin/lizard`. Upgrades require an image rebuild:

```sh
cd ~/.pi/agent/extensions/gondolin
./build-image.sh
```

The host build requires Python 3, network access, Homebrew e2fsprogs/QEMU, and the
existing Gondolin npm dependencies. Its final `node smoke-audit.mjs pi-dev:latest`
boots a fresh image, disables guest networking and verifies the version plus real
TypeScript/Python fixtures. Existing images without pins explain how to rebuild.
Outside Gondolin, the default interpreter is `/usr/bin/python3` (never a project
PATH executable). Provide the same installed versions through an isolated Python
(`PI_AUDIT_PYTHON=/absolute/path/to/venv/bin/python`). Nothing installs automatically.

## Analysis contract and limits

The worker uses Lizard's verified `get_reader_for` and
`analyze_file.analyze_source_code` APIs, not CLI tables or a nonexistent JSON flag.
CLI warning exit 1 is irrelevant to this API: hotspots are data, worker failures
are nonzero errors. The pinned readers cover C/C++, Java, C#, JS, Python, Objective-C,
TTCN, Ruby, PHP, Swift, Scala, GDScript, Go, Lua, Rust, TypeScript, Fortran, Kotlin,
Solidity, Erlang, Zig, JSX, TSX, Vue and Perl; actual filename eligibility is determined
by the pinned reader. Unsupported files are counted separately from analyzed files.
Lizard is a lightweight heuristic parser, not a compiler or security scanner.

Thresholds are strict `>`: complexity 15, non-comment function lines 80, parameters 5.
Multiple exceeded metrics combine into one finding. Rank is the sum of proportional
threshold exceedances, then stable path/line/name order—not a universal health score.

Containing Git worktree root is used; outside Git, the current canonical directory.
Git discovery uses `/usr/bin/git`, is NUL-delimited, without shell interpolation, external diff, textconv,
hooks, clean/process filters or fsmonitor. Filters are disabled even for name-only
diff (which would otherwise run them while hashing); filter-normalized files may
therefore be included conservatively. Ignore rules apply to tracked files too. Non-Git scans respect
nested `.gitignore` and `.ignore`; Git uses its standard ignore rules. Git trust is granted only for the explicitly
requested containing worktree (needed for host-owned VFS files), never `*`. Known dependency,
build, generated, secret and metadata paths are excluded. All symlinks are skipped,
even internal ones; nested repositories/submodules are not traversed. Unreadable,
conflicted, oversized, binary and racing files make results **partial**, not clean.
Parent directories are opened with no-follow descriptors before source reads.

Defaults: 5,000 eligible files, 1 MiB/file, 32 MiB total source, 100,000 discovery
entries, 20,000 functions, 120 seconds, 8 MiB result output, 1,000 issue details.
Configure limits with host environment `PI_AUDIT_FILES`, `PI_AUDIT_FILE_BYTES`,
`PI_AUDIT_TOTAL_BYTES`, `PI_AUDIT_ENTRIES`, `PI_AUDIT_FUNCTIONS`, `PI_AUDIT_SECONDS`
(positive integers, at most four times the defaults). Output/detail caps stay fixed.
Limits fail or explicitly mark incomplete results; they do not imply a clean scan.

Private host-side reports live in `getAgentDir()/audit-reports/<SHA256(canonical-root)>/`.
JSON and readable Markdown contain metadata, fingerprints and metrics, **not source
copies or environment data**. Directory/file permissions are 0700/0600, writes are
atomic, and project locks exclude concurrent scans. Partial attempts are saved but do
not replace the completed-report pointer; failures/cancellation preserve it too.
A crash can leave `scan.lock`: remove it manually only after confirming no scan is
running. No automatic lock stealing, retention pruning, uploads or background scans.
A store inside the audited repository is refused. Separate worktrees have separate
identities. Worktrees whose Git metadata lies outside the VM mount fail with guidance
to restart with an accessible worktree root; they never silently switch scope.

## Validation and current delivery status

```sh
PI_AUDIT_TEST_PYTHON=/path/to/pinned/python node --test extensions/audit/*.test.mjs
/path/to/pinned/python -I extensions/audit/runner.test.py
```

Tests exercise strict thresholds, combined ranking, schema/process failure, bridge
routing/fail-closed behavior, timeout/cancellation/overflow, command selection and
stale refresh without AI calls, private persistence/locking, partial preservation,
TypeScript/Python/Go/Rust readers, nested ignores, parse diagnostics, source races,
limits, merge conflicts, separate worktrees, and Git changed/unborn/staged/unstaged/
untracked/renamed/deleted/nested/unusual-path/symlink cases. Universal-wheel staging
and real TypeScript/Python API scans have also passed in the Alpine VM.
The real fresh-image build, offline VM smoke, Pi command/UI integration, native
process cancellation, permission enforcement and host deployment still require host
validation. QEMU/Homebrew and the live Pi directory are not mounted here. Do not treat
mock/unit checks as proof of the runtime boundary. This initial implementation remains
**pending host acceptance**, not a fully validated release.

API reference used: [Pi v1.6.0 extensions](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/extensions.md),
[message handoff example](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/examples/extensions/send-user-message.ts),
[event bus example](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/examples/extensions/event-bus.ts).

### Implementation validation record

- Audit suite: 16 Node command/core/bridge tests and 9 pinned-Python worker tests.
- Real working-tree scan in Alpine: 111 supported files analyzed, 42 hotspots,
  complete with no skipped/error cases at the time of validation. No report was
  persisted and no source was changed by that scan.
- Hash-verified wheel staging passed, followed by TypeScript/Python scans against
  the staged packages. This is not a fresh-image/offline VM smoke result.
- 18 publication/deployment unit tests pass; setup preview and ShellCheck pass.
- Existing targeted regressions: 128 assertions pass; two test-file failures
  (`perms.test.mjs`, `permission-gate.test.mjs`) require the unmounted host Pi
  `install/current-version` file. No host paths were fabricated to bypass this.
- `check-public.py --paths-only` passes for the existing index; the full check is
  blocked by missing Gitleaks. New unstaged sources were checked against both
  working-tree allowlists, but have not received a Gitleaks scan. Nothing staged.
- Live host deployment was not attempted: the live Pi directory, Homebrew and
  QEMU are unavailable in this VM. On the host, run the full publication check,
  preview/apply, rebuild the image (which runs offline smoke), then `/reload`
  and exercise scan/show/cancel/fix under both sandbox modes.
