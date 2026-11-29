# Host sandbox mode: plan

**Status: implemented (milestones 0–5); experimental.** Replaces an earlier research
branch (native broker / Endpoint Security investigation) with a smaller, practical design.

## Goal

Run Pi directly on the Mac in project directory X. Work inside X is immediate and
free of prompts. Anything that would touch the outside world (writes outside X,
writes to files inside X that run automatically later, reads of secrets) **asks
first**. This protects against mistakes and common attacks; it is not an airtight
boundary. Gondolin remains the strong option.

## Design in one picture

```
pi --no-vm  (Pi itself unsandboxed, trusted)
 ├─ bash tool ──► sandbox-exec -f <profile> bash -c "<cmd>"   (kernel-enforced)
 │                  └─ blocked? violation → ask → grant → model reruns
 ├─ read/write/edit ──► same policy, checked before the call → ask
 └─ user `!` commands ──► unsandboxed (the user is the actor; decided)
```

A single **policy** decides `allow | ask` for `(operation, path)`. The sandbox
profile is generated from it, and the file-tool hook consults it. Grants approved
in either place apply to both.

## Policy

**Write, allowed without asking**
- X (the session start directory, realpath, fixed for the session)
- Temp: `/private/tmp`, `/private/var/tmp`, `$TMPDIR` / `DARWIN_USER_TEMP_DIR`,
  `DARWIN_USER_CACHE_DIR`; required `/dev` nodes (`null`, `tty*`, `fd/*`, `ptmx`)
- Caches: `~/Library/Caches`, `~/.cache`, `~/.npm`, `~/Library/pnpm`, `~/.yarn`,
  `~/.bun/install/cache`, `~/.deno`, `~/.cargo/{registry,git}`, `~/go/pkg/mod`,
  `~/.gradle/{caches,wrapper}`, `~/.m2/repository`, `~/.gem`,
  `~/Library/Developer/Xcode/DerivedData`
- Tool histories: `~/.node_repl_history`, `~/.python_history`, `~/.lesshst`,
  `~/.viminfo`, `~/.config/configstore`

**Write, ask: everything else**, including these protected paths inside X:
`.git/hooks/`, `.git/config`, `.gitmodules`, `.vscode/`, `.idea/`, `.zed/`,
`.envrc`, `.pi/`, `.claude/`, `.mcp.json`, `AGENTS.md`, `.npmrc`, `.yarnrc*`,
`.pnpmfile.cjs`, shell rc files. Outside paths are not special-cased: config such as
`~/.ssh`, `~/.gitconfig`, `~/.cargo/bin` and `/opt/homebrew` simply fall under "ask".

**Read, ask** (everything else is readable):
- Names: `.env*` (except `.example/.sample/.template`), `.dev.vars`, `.netrc`,
  `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_*` keys
- Directories: `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.docker/config.json`,
  `~/.pi/agent/auth.json`, `~/Library/Keychains`

**Secret masking.** Once a secret file read is approved, its values are known to the
extension. Bash and read output is filtered so those values appear as `«secret:NAME»`.
The agent can then use the file (for example, a command that loads `.env`) without
the keys entering the model context. This is best effort: it catches verbatim values,
not encoded or transformed ones. The prompt says so.

**Approval choices:** `Allow once` · `Allow for this session` · `Always allow (this project)` · `Deny`.
"Allow once" grants the paths only to the next run of the exact same bash command
(or lets one file-tool call through). Session grants for devices (`/dev/…`) are
always the exact node, never a folder.
"Always" is stored in a local-only file, `~/.pi/agent/sandbox.json`. That file is never
in the repo, so a cloned project cannot grant itself access. No answer, cancel, or
no UI (print/RPC without UI) all mean deny.

**Symlinks** resolve to their real target before checking, in both the profile
(Seatbelt checks the resolved path) and the hook (realpath). **Hard links:**
write/edit asks when an in-X file has `nlink > 1`. Bash through a pre-existing
hard link is a documented gap, the same as Anthropic's sandbox-runtime on macOS.

## Bash flow

1. Build the profile once per session (and again whenever grants change):
   `(allow default)`, `(deny file-write*)`, `(allow file-write* <allowed>)`,
   `(deny file-write* <protected in X>)`, `(deny file-read* <secrets>)`, plus each
   deny tagged `(with message "pi-sbx:<session>")`.
2. Run each command as `sandbox-exec -f <profile> <shell> -c <cmd>`, plugged in
   through `createBashTool(cwd, { operations })`, the same mechanism Gondolin uses.
3. Collect violations for that command from a single per-session
   `log stream --style ndjson` filtered on the tag. *Implemented fallback* (device
   denials such as serial ports were seen without a log entry): when the output says
   `Operation not permitted`, wait once more for the log, then treat absolute/`~`
   paths on those lines as violations if the current policy would block them.
4. If there were violations: show one prompt listing the blocked operations and
   paths. If approved, add grants, rebuild the profile, and append to the tool result:
   *"Blocked: write ~/.foo. The user approved it; rerun if still needed (the first
   run may have partly completed)."* *Decided:* the model decides whether to rerun, because it
   knows whether the command is safe to repeat. Pi never reruns automatically, so
   nothing executes twice.
5. Escape hatch: the prompt also offers `Run unsandboxed once` for commands that
   need many outside paths (rare, explicit).

## Activation and interaction with existing extensions

- *Decided:* `pi` → Gondolin, exactly as today. `pi --no-vm` → host **with**
  sandbox (new default for host mode). `pi --no-vm --no-sandbox` → current
  unrestricted host behavior. The footer status shows `sandbox: X`.
- If `sandbox-exec` is missing or fails to start, Pi stops with a clear error and
  never silently falls back to unsandboxed.
- `permission-gate`: in a sandboxed session (host sandbox or Gondolin), skip the `rm`
  removal prompt; see milestone 4. Keep the other dangerous-command prompts.
- `protected-paths`, `commit-gate`, `start-guard`, `git-checkpoint`: unchanged.
- `/sandbox` command: show X, the active rules, and session/always grants; revoke a grant.

## Files

```
extensions/sandbox/
  index.ts      activation, bash operations, file-tool hook, prompts, /sandbox
  policy.ts     defaults, classify(op, path) → allow|ask, grants, persistence
  profile.ts    policy → Seatbelt profile text (pure)
  violations.ts log-stream watcher → per-command violations
  mask.ts       secret value masking (pure)
extensions/tests/sandbox.test.mjs   policy, profile, mask, hook (portable)
```

Target size: roughly 400–500 lines plus tests. No native helper, no dependencies.
`@anthropic-ai/sandbox-runtime` was considered; it is larger than needed and does
not fit the ask/grant flow. Its rules informed the defaults.

## Milestones

0. **Mac spike (user runs, ~15 min).** Confirm: profile with `-D`/`param`, tagged
   violations show up in `log stream`, `$TMPDIR` paths, and timing of
   `npm install`/test with and without the sandbox. Decides step 3 of the bash flow.
   *Result (macOS 15.1.1, arm64):* all fixture checks behave as designed, and
   hard links are the known gap. Tagged violations do appear in `log stream`
   (format: `Sandbox: proc(pid) deny(1) <op> <path>\n<tag>`), so step 3 uses the log.
   Some blocks give no `EPERM` text (perl exits silently), which is why the log is needed.
   Overhead is about 8 ms per command. `npm install && npm test` in a real project
   needed no extra allow-list entries. `/dev/dtracehelper` is noise and must be allowed.
   Commands must run with stdin closed, or `rm` hangs on an "override?" question.
1. **Sandboxed bash, no prompts:** profile, wrapper, violations reported to the
   model. Already useful on its own. *Done.*
2. **Ask flow:** grants, prompt, "always" persistence, file-tool hook (read/write/edit/
   grep/find/ls), grep secret-line filtering, `/sandbox`. *Done; tested on the Mac.*
3. **Secret reads:** read ask + masking. *Done:* approved secret files (and files directly
   inside approved secret directories) are parsed. Masking runs in a `tool_result` hook, so
   it covers every tool, including custom/MCP tools and bash's structured output. Plain
   config words (`localhost`, `development`, `true`) are not masked.
4. **Gondolin: no prompts for file changes in the VM.** Inside Gondolin, the VM is
   already the boundary, so `rm`, deletes and renames on the mounted workspace and
   caches should not ask. Today `permission-gate` (bash `rm`) and
   `gondolin/deletion-gate.ts` (VFS removals) both prompt. Mark the session as
   sandboxed once the VM starts (a `sandboxed` flag in `shared/removal-session.ts`),
   skip both removal prompts when it is set, and keep every other dangerous-command
   check (`sudo`, force push, …) plus commit/credential approvals. This was first
   prototyped on the earlier research branch, then ported here with its tests. The same flag also covers the host sandbox: removals inside
   X are free, and outside X the kernel already blocks them and asks. *Done (ported).*
5. **Wrap-up:** README/SHARING (including local-only `~/.pi/agent/sandbox.json`),
   `.gitignore`/`public-files.json`/`resources.json`, `check-public.py`. *Done, except
   `check-public.py`, which needs Gitleaks on the Mac.*

## Tests

- **Portable (CI/VM):** classify table, profile generation snapshot, path
  canonicalization (symlinks, `~`, `..`), grant scoping, deny on no UI or cancel,
  masking, hook behavior with a mocked Pi API.
- **Mac checklist (user):** inside write OK; `echo > ~/x` blocked → prompt → grant
  works on rerun; `.git/hooks` write asks; `cat .env` asks and output is masked;
  child process (`python -c`) blocked the same way; normal workflow in two real
  projects (install, test, build, dev server) with the prompt count noted.

## Known gaps (documented, accepted)

Pre-existing hard links through bash; asking other running programs to write
(`open`, `osascript`, the Docker daemon, a local server); network access left open;
environment variables are inherited; cache poisoning; anything approved to run
unsandboxed. These are the reasons Gondolin remains the strong option.

## Out of scope

Native helpers, Endpoint Security, FSKit, copy/apply workflows, Linux support
(bubblewrap could slot into `profile.ts` later), and network allowlists.
