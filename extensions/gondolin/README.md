# Gondolin

## GitHub credentials and raw Git

The host-credentials instruction originates in `index.ts` → `describeSandbox()`
and is injected by `before_agent_start`; it is not an upstream Pi instruction.
`credentials.ts` supplies guest placeholders and brokers approved outbound HTTPS
requests. `GH_TOKEN` provides host-backed GitHub credentials **inside Gondolin**,
not host-shell execution. Raw Git does not automatically use `GH_TOKEN`, macOS
Keychain credentials or host Git configuration. A username alone is not authentication.

### Supported mechanism

VM startup configures this helper in the guest's `/etc/gitconfig`:

```sh
git config --system credential.https://github.com.helper '!gh auth git-credential'
```

For an `https://github.com/OWNER/REPO.git` remote, Git invokes the guest `gh`
helper. The helper reads the guest `GH_TOKEN` placeholder and returns it as the
password. Git sends HTTP Basic authentication; Gondolin decodes its
`username:password` header and substitutes the real host token **after approval**.
The real token stays out of the guest. This is the supported raw Git credential
mechanism, not a guarantee of repository access or sufficient token permissions.
SSH authentication is not configured by this broker.

Evidence: the startup setup in `index.ts`, Basic-header detection and approval in
`credentials.ts`, `gh auth git-credential --help`, and the installed Gondolin
0.14.0 package's `README.md` and `dist/src/http/hooks.js` (Basic-header placeholder
substitution). A local helper check with a synthetic token confirms placeholder
password output; it does not validate a live authenticated fetch or push.

### Verify before authenticated operations

For GitHub operations—including fetch, clone, pull, push, and Git commands
spawned by pre-commit—verify the actual command's remote URL, effective helper
and inherited environment. For example, inspect the helper for the target URL:

```sh
command -v gh
test -n "${GH_TOKEN:-}"                 # presence only; never print the token
git config --get-urlmatch credential.helper https://github.com/OWNER/REPO.git
git config --show-origin --get-all credential.https://github.com.helper
```

Confirm the effective helper is `!gh auth git-credential`. Check for repository,
command-line and environment overrides, URL rewrites, and additional helpers
that could supply different credentials. Hook subprocesses must retain the
placeholder environment and supported configuration too; a passing top-level
check does not establish that for a hook with different settings. Before clone,
check the destination URL and the configuration applicable to that invocation.
If the supported method cannot be established for the actual command, report
the authentication blocker rather than inventing a method or claiming it works.
Do not switch to host execution on the strength of `GH_TOKEN`.

Treat TLS failures separately from authentication failures. Do not retry a TLS
failure merely by changing the username or disable TLS verification. Preserve
credential-approval requirements; on a `pi-gondolin` 403, stop and report the
broker block (denial or missing host credentials), without retrying or bypassing
it. **Never bypass required hooks.** Push only after explicit push authorization,
using the supported credential mechanism; permission to commit does not authorize
pushing.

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
