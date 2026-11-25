# Gondolin web apps

Ask Pi to **run the app**. The Gondolin extension supplies instructions to start
it inside the VM, keep it alive across tool calls, read its actual HTTP port from
its logs, and call `gondolin_app` to expose it. The tool verifies guest and host
HTTP responses before returning a browser URL such as `http://127.0.0.1:49152`.
This is agent-guided setup, not automatic discovery of every listening service.
The exposure tool does not start the app itself.

## Access and commands

- `gondolin_app` actions: `expose`, `status`, `check`, `close`.
- `expose` requires `guestPort` (1–65535); optional `checkPath` defaults to `/`,
  and `waitMs` defaults to 15000 (maximum 60000).
- `/gondolin expose 3000` exposes an already-running guest app.
- `/gondolin check` checks guest and host readiness; `/gondolin close` removes access.
- Bare `/gondolin` displays VM status and the current app URL.

Each VM owns one gateway, bound only to host `127.0.0.1`, with an OS-allocated
port. Multiple Pi/Gondolin sessions can expose applications simultaneously even
when all their apps use guest port 3000. One app per VM is exposed at `/` rather
than under a framework-sensitive subpath. Close the current exposure before
exposing a different guest port. Repeated exposure reuses the same gateway URL.
Guest apps may bind to `127.0.0.1`; no guest `0.0.0.0` binding is needed.

Readiness accepts HTTP 2xx/3xx without following redirects or buffering bodies.
Use a suitable local `checkPath` for authentication-protected apps. This verifies
reachability, not page rendering or the correctness of a redirect destination.
The host probe uses a fixed loopback destination, without host credentials or
proxy configuration. Status reports exposure configuration, not current health;
use `check` to test a previously returned URL again.

HTTP and WebSocket upgrades are supported. Development-server hot reload usually
works through the same browser URL; frameworks with an explicitly configured
WebSocket port or canonical URL may need that configuration adjusted. Framework
and browser acceptance still require an end-to-end smoke check.

## Lifecycle and security

No gateway starts merely because a VM is running. Exposure is intentional when
Pi starts an app for browser access, or when the user invokes the expose command.
Host/Origin and browser fetch-site checks reject DNS-rebinding and cross-origin
requests. The gateway also limits guest-modified routes to the selected app port
and root prefix. Local applications and same-origin browser pages can still
access the service; it is not an authentication boundary. There is no LAN/public
exposure or arbitrary TCP forwarding.

`close` removes routes and denies new upstream requests. It does **not** stop
the guest process or terminate established WebSocket/streaming connections.
Gondolin 0.14 caches its gateway handle, so the idle listener stays allocated for
reliable re-exposure until VM shutdown. Shutdown clears app routes, begins closing
the gateway with a one-second drain limit for established connections, then lets
`VM.close()` destroy the guest processes. URLs are ephemeral and are
not restored from old session transcripts after a reload or restart.

## Source and validation

- `apps.ts`: session-owned gateway management, fixed-loopback probes and agent guidance.
- `index.ts`: tool, slash-command, lifecycle and system-prompt wiring.
- `../tests/gondolin-apps.test.mjs`: real installed HTTP/WebSocket gateway with an
  in-memory VM adapter; concurrent URLs, readiness, security, cancellation and cleanup.

Run `node --test extensions/tests/gondolin-apps.test.mjs` from the checkout.
These tests do not boot QEMU or write guest images, host configuration or logs.
They are not a substitute for a real VM/browser test.
