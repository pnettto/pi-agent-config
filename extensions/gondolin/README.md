# Gondolin

## Guest image

The custom image includes Alpine’s `pnpm` on `PATH` for projects whose Git hooks
need it. The image build checks that `pnpm --version` works offline. The bundled
version follows Alpine’s package; check compatibility if your project pins pnpm.

After deploying image configuration changes, run
`~/.pi/agent/extensions/gondolin/build-image.sh` on the host and start a new Pi
session to use the rebuilt image.

## Node dependencies on macOS

Use `gondolin_host_package` for Mac-side npm/pnpm installs, tests, builds, and
formatter checks in the shared project. Pi’s standard approval panel shows the exact arguments,
executable and directory; the default is **Do not run**. In `/perms`, find
**npm / pnpm** under **Mac commands**. No grant or preset can skip the one-time
approval. Commands can run project and
dependency code with your Mac user’s access. The package manager must be on
Pi’s host PATH. This tool is for finite tasks, not dev servers.

Guest writes into shared Mac `node_modules` are blocked, including nested
workspaces. This prevents accidental guest installs; it is not isolation from
malicious changes to the rest of the shared checkout. The separate Linux native
binding cache still works. For Linux package installs use a VM-local checkout;
a separate pnpm store alone does not separate `node_modules`.

Run the focused regression tests with `PI_NODE_MODULES=<Pi node_modules> node --test extensions/tests/gondolin-host-package.test.mjs`.
For live validation, start a new Pi session in a trusted project, decline one
`pnpm --version` request and approve another, then run the project's normal
checks through the tool.

## Mac commands in `/perms`

In a Gondolin session on macOS, select **Mac commands** and press `e` to
expand it. Like other permissions, `[ ]` means Ask and `[x]` means skip approval.
Space toggles Git reads; Enter applies the change for this session. Presets
and `/perms all` don’t change it; `/perms reset` restores Ask.

| Mac action | Approval |
| --- | --- |
| `pnpm`, `npm` | Always ask |
| Git status, diff against HEAD, recent log | Ask by default; can skip approval |
| Git commit (staged changes only) | Always ask |
| Git push (non-force, SSH `origin`, one destination branch) | Always ask |

Use `gondolin_host_git` when the Mac Git setup is needed, for example for
commit signing or hooks. Git reads run fixed commands in a separate read-only
macOS sandbox and never fall back to running outside it. Use guest Git if that
sandbox isn’t available. Git approvals use the same panel and writes keep hooks enabled. A push needs its own
approval and explicit authorization; approving a commit does not approve a push.
HTTPS Git and `gh` still use the guest credential broker below.

## Git/GitHub execution policy

Use **Git inside the VM for local repository work**: status, diffs, history,
staging, commits, and other explicitly authorized local changes.

For authorized remote operations, **run guest `gh` or HTTPS Git through bash**:
fetch, clone, pull, push, remote queries, GitHub API calls, and hook network access.
Make the intended operation directly; do not wait for a separate account tool or
ask the user to run `/perms` first. Keep required hooks enabled.

| If you ask Pi to… | What Pi does |
| --- | --- |
| Commit | Review, check, and stage the intended changes, then commit. Guest Git is the default; use Mac Git when Mac hooks or signing are needed. |
| Push | Verify the branch and destination, then push without force. For HTTPS, use guest Git with the broker. Mac push only supports SSH `origin`; if you specifically ask for Mac-side HTTPS, Pi explains the limitation and asks before switching to guest Git. |
| Open a PR | Run guest `gh pr create` for the intended head and base, then report the URL. If the branch needs to be pushed first and you didn't ask for a push, Pi asks. |
| Commit, push, and open a PR | Do all three in order, keep the normal approval prompts, and stop if a step fails. |

A commit request doesn't authorize a push, and a PR request doesn't authorize
a merge. Pi doesn't change the remote to work around an unsupported transport.

### Existing host credential broker

`credentials.ts` supplies guest placeholders and brokers outbound HTTPS requests.
VM startup configures the guest `!gh auth git-credential` helper. An authenticated
request triggers a host-side approval panel (this command / this session / deny).
After approval, the broker reads credentials from host Keychain or `gh auth token`
and exchanges the placeholder outside the VM. Real tokens are not copied into
the guest or returned to the model. Never print tokens or bypass the broker.
Session approval uses the same grant as `/perms accounts:github`.

The guidance originates in `index.ts` → `describeSandbox()` and is injected by
`before_agent_start`; the matching global preference lives in `defaults/AGENTS.md`.
In host-sandbox mode, the existing host CLI runs through sandboxed bash instead;
blocked credential/config file access uses sandbox prompts, not Gondolin's account
broker. `/perms accounts:github` does not grant host-sandbox file access.

Treat TLS failures separately from authentication failures. Do not retry TLS
failures by changing usernames or disable TLS verification. On a `pi-gondolin`
403, stop and report the broker block without retrying or bypassing it.

## Web apps

Ask Pi to **run the app**. The Gondolin extension supplies instructions to start
it inside the VM, keep it alive across tool calls, read its actual HTTP port from
its logs, and call `gondolin_app` to expose it. The tool verifies guest and host
HTTP responses before returning a browser URL such as `http://127.0.0.1:49152`.
This is agent-guided setup, not automatic discovery of every listening service.
The exposure tool does not start the app itself.

## Access and commands

- `gondolin_app` actions: `expose`, `status`, `check`, `close`, `kill`.
- `expose` requires `guestPort` (1–65535); optional `checkPath` defaults to `/`,
  and `waitMs` defaults to 15000 (maximum 60000).
- `/web` and `/web list` open the shared full-screen list/detail management panel in TUI mode; other modes print readiness and URLs. Panel keys: `o` open, `r` refresh, `e` expose/re-expose selected (preserves its readiness path), `c` close selected, `a` close all, `x` show an inline kill confirmation (`y` confirms, `n` or Esc cancels; Enter does not kill); `/` searches.
- Kill confirmation and new-port entry are rendered inside the app panel, not as hidden dialogs behind its overlay. Port entry uses Enter to expose and Esc to cancel; invalid input stays editable.
- `/web help` shows commands without starting a VM.
- `/web expose 3000` exposes an already-running guest app. The panel has no New action or port-entry prompt.
- `/web close <port>` closes one app; `/web close all` closes all browser access. Bare close works only with zero or one exposed app. Closed apps remain listed; `/web expose <port>` or panel `e` re-enables access at the same URL. Servers and existing connections keep running.
- `/web kill <port>` stops the guest TCP listener process(es), whether exposed or closed. Successful kills remove the app from the panel, inventory and port completions. The tool’s `kill` action requires `guestPort`; there is no kill-all command.
- Tool `status` and `check` return all known apps (including closed entries; successfully killed apps are removed) unless `guestPort` selects one. Tool `close` accepts `guestPort` or `all=true`. Aggregate exposure/readiness and the footer count exposed apps only; closed entries report `ready: false` and can still report guest HTTP health.

Each guest port receives a separate OS-allocated host-loopback root URL, automatically. The SDK owns one HTTP/WebSocket gateway; additional transparent loopback listeners preserve Host/Origin and forward only to that gateway. Its guarded request hook chooses the approved guest port. No framework-sensitive subpaths or manual host ports are needed. Re-exposing a guest port reuses its URL during the session.
Guest apps may bind to `127.0.0.1`; no guest `0.0.0.0` binding is needed.

Readiness accepts HTTP 2xx/3xx without following redirects or buffering bodies.
Use a suitable local `checkPath` for authentication-protected apps. This verifies
reachability, not page rendering or the correctness of a redirect destination.
The host probe uses a fixed loopback destination, without host credentials or
proxy configuration. Status reports exposure configuration, not current health;
use `/web list` (or `gondolin_app action=check`) to test a previously returned URL again.

HTTP and WebSocket upgrades are supported. Development-server hot reload usually
works through the same browser URL; frameworks with an explicitly configured
WebSocket port or canonical URL may need that configuration adjusted. Framework
and browser acceptance still require an end-to-end smoke check.

## Lifecycle and security

No gateway starts merely because a VM is running. Exposure is intentional when
Pi starts an app for browser access, or when the user invokes the expose command.
Host/Origin and browser fetch-site checks reject DNS-rebinding and cross-origin
requests. The gateway also limits guest-modified routes to the approved Host-selected app ports
and root prefix. Local applications and same-origin browser pages can still
access the service; it is not an authentication boundary. There is no LAN/public
exposure or arbitrary TCP forwarding.

`close` disables the selected app’s Host mapping and denies new upstream requests; closing all removes routes. It does **not** stop
the guest process or terminate established WebSocket/streaming connections.
`kill` first closes browser access, then runs Python inside the VM to identify
IPv4/IPv6 TCP listeners on the exact port. Linux pidfds pin process identities to
avoid signalling a reused PID. It sends TERM, waits up to two seconds, then sends
KILL to survivors and verifies that the port has no listener. An already empty
port is a successful no-op. Successful kills remove the selected inventory entry; idle listeners remain owned until shutdown and can be reused after restarting and exposing the server. Failures keep the entry listed with access closed and are reported rather
than claiming the server stopped. Python 3 with Linux pidfd support is required
(included in the guest image). No process-name matching, host execution or
process-group killing is used.

If one process serves several ports, killing it stops those ports too. A supervisor
may restart the server; if the port is occupied at verification, kill reports a
failure and does not chase newly spawned processes. Wrapper/supervisor processes
that do not own the listening socket are not killed. Restart a killed server
before re-exposing it; the extension does not restart it for you.

Gondolin 0.14 caches its gateway handle, so the idle listeners stay allocated for
reliable re-exposure until VM shutdown. Shutdown clears app routes, begins closing
the gateway with a one-second drain limit for established connections, then lets
`VM.close()` destroy the guest processes. URLs are ephemeral and are
not restored from old session transcripts after a reload or restart.

## Source and validation

- `apps.ts`: session-owned gateway management, fixed-loopback probes and agent guidance.
- `kill.ts`: guest-only listener termination with pinned process identities.
- `index.ts`: tool, slash-command, lifecycle and system-prompt wiring.
- `web-panel.ts`: shared explorer-style app browser and controls with inline kill confirmation and explicit focus handling.
- `../tests/gondolin-apps.test.mjs`: real installed HTTP/WebSocket gateway with an
  in-memory VM adapter; concurrent URLs, readiness, security, cancellation and cleanup.

Run `node --test extensions/tests/gondolin-apps.test.mjs` from the checkout.
These tests do not boot QEMU or write guest images, host configuration or logs.
On Linux they also spawn disposable Python listeners to check graceful/forced
termination, IPv4/IPv6 and isolation of other ports; those checks skip on macOS.
They are not a substitute for a real VM/browser test.

Panel regression tests cover real Pi overlay input/focus, kill confirmation/cancellation, port entry, error recovery and resize/theme handling.

Run: `PI_NODE_MODULES=<Pi node_modules> node --test extensions/tests/gondolin-web-panel.test.mjs`.
