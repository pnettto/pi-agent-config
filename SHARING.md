# Sharing Pi configuration safely

This repository is `pnettto/pi-agent-config`. Keep its working tree outside the
live `~/.pi/agent` directory. The original `pi-extensions` GitHub repository is
archived and points here.

## Layout and privacy

- `extensions/`: reusable extension source, helpers, and tests.
- `extensions/parallel-web.ts`: default Parallel search/extract, replacing
  `deepseek-web.ts`. `/web-search setup` uses a masked macOS dialog to save the key in
  Keychain (`pi-parallel`, current user); it is preferred to an environment key.
  `extensions/shared/parallel-keychain.ts` keeps secret-bearing subprocess output
  private. A standard AppleScript masked dialog collects the key; `security -i`
  saves it through private stdin, not plaintext files or secret-bearing process
  arguments. Exact read-back is verified. `PARALLEL_API_KEY` remains a host-only fallback. Keys never
  go in chat, tracked files or guest credential configuration. The first missing
  key or HTTP 401 can open setup once in interactive macOS Pi; no automatic API
  replay after HTTP failure. Queries and page URLs are sent to Parallel.
- `extensions/shared/panel.ts`: shared full-screen panel UI with centered content; `shared/PANELS.md` documents
  its design contract. These helpers use the existing shared resource, not separate
  auto-loaded extension entrypoints.
- `extensions/gondolin/`: `/gondolin` shows VM status; `/web list|help|expose|close`
  manages exposed browser apps in the current session. `/web list` checks readiness;
  `/web close` removes access, not the server process. Search controls use `/web-search`.
- `extensions/sandbox/`: macOS host sandbox for `pi --no-vm` (design and status in
  `SANDBOX-PLAN.md`). Approvals marked "always" are saved per project in the
  local-only `sandbox.json`, never in a project or this repo.
- `scripts/sandbox-spike.sh`: macOS check of `sandbox-exec` behavior on disposable
  `/tmp` fixtures, plus optional timing of a real workflow. Not deployed.
- `prompts/`: shared prompt templates, never generated reports or personal context.
  `/talk` and its aliases provide discussion guidance; `/nano` (`/sentence`),
  `/mini` (`/paragraph`), `/short`, `/long`, and `/expand` guide answer length and detail.
  `/ship` requests reviewed
  commit-and-push work without a deployment step or approval bypass. The former
  `extensions/yolo.ts` is retired and removed by managed deployment.
- `defaults/settings.json`: selected safe defaults, NOT live settings.
- `defaults/keybindings.json`: shared shortcuts; deployed as `keybindings.json`.
- `defaults/models.json`: optional DeepSeek provider template; not deployed.
- `docs/pi-configuration-highlights.md` and `docs/pi-configuration-slides.html`:
  presentation about shared features, not deployed. Screenshots in `docs/pi-slides/`
  come from real panels using demo data, including the browser-access replay.
  The Parallel slide renders excerpts from public search results. No screenshot
  uses private session material.
- `docs/prototypes/`: self-contained, synthetic visual studies; not deployed and
  never connected to live sessions or settings.
- `themes/`: base `pnetto-dark` / `pnetto-light` plus ten selected mood themes.
  `extensions/shared/mood-catalog.ts` holds display metadata; the mood renderer
  adapter is display-only, shares a reversible Markdown dispatcher with prose-width,
  and never changes tool execution, permissions or model context. The separate
  session-scoped terminal adapter synchronizes default foreground/background colors
  via OSC 10/11 and restores configured colors via OSC 110/111 on shutdown or a
  non-mood theme. It never edits terminal configuration files.
- `sounds/Kalimba.mp3`: self-made notification chime used by `notify.ts`.
- `AGENTS.md`: project-only maintenance instructions; never deployed.
- `defaults/AGENTS.md`: shared global preferences, deployed as Pi’s `AGENTS.md`.
- `setup.sh` / `scripts/setup.py`: preview and copy-based deployment. A local
  `.pi-agent-config-state.json` tracks ownership; it is not publishable.
- `scripts/pi-launcher.py`: tracked, pre-start home/depth guard for managed Pi.
- `scripts/manage-pi-launcher.py`: explicit launcher install/repair and read-only PATH check;
  replaced launchers are backed up privately in `setup-backups/`. `bin/` stays untracked.
- `scripts/test_pi_launcher.py`: isolated policy, release-switch, and repair tests.
- `resources.json`: explicit resource entries. Directory entries deploy only files
  also listed in `public-files.json`; `launchers` is used only by the launcher manager.
- `public-files.json`: exact files permitted in the Git index.

The root `.gitignore` denies everything by default and allows exact source paths.
New shared files must be added deliberately to BOTH `.gitignore` and
`public-files.json`. Never approve credentials, live settings, session transcripts,
reports, logs, caches, installer state, installed dependencies, or VM images. The only approved
audio is the self-made `sounds/Kalimba.mp3`.
Ignoring is not a security guarantee: tracked content still needs manual review.

## This computer

Edit shared files in the checkout, run `./setup.sh preview` and `./setup.sh apply`,
then reload or restart Pi. See [SETUP.md](SETUP.md) for conflict handling and the
one-time migration from an in-place checkout. Deployment does not read or write
live settings or update the launcher. Manage both separately if needed.

## Another computer

See **[SETUP.md](SETUP.md)**. Clone outside the live directory, preview, and
apply. Authenticate and configure private integrations separately. Update the
checkout yourself and reapply. Nothing from the deployed directory is copied back.

## Before publishing

Install Gitleaks (`brew install gitleaks` on macOS). In the source checkout, review
`git config --local --get core.hooksPath` and any existing hooks, then explicitly
set `git config --local core.hooksPath .githooks` if not already configured.
Deployment does not configure hooks. Both hooks fail closed when Gitleaks is
missing or reports a finding. They validate exact approved paths, reject
symlinks/submodules, scan staged blobs rather than working files, and scan Git
history. Both scans print verbose, redacted findings with file, line and rule
details; failures still block publication. Current index paths use the staged
`public-files.json`. Pre-push also
checks every commit reachable from all refs against that commit's own
`public-files.json`, not the current branch's list. Missing or malformed policies
fail closed; historical approvals never authorize files in the current index.
Each commit's policy is reviewed source, not independent proof of safety; secret
scanning still covers all refs. CI repeats checks after upload; it is not a
prevention boundary.

1. Review `git diff` and `git diff --cached` for confidential material.
2. Approve intended new source paths in `.gitignore` and `public-files.json`.
3. Run `python3 scripts/check-public.py --history` after staging.
4. Commit, review outgoing commits, and push normally. Do not bypass hooks or
   use unattended publishing in this repository. `/ship` must still respect
   publication checks, hooks, and approval gates.

Scanners cannot understand all sensitive prose. Keep GitHub secret scanning and
push protection enabled where available. If a real secret is published, revoke
or rotate it first; deleting the current file is insufficient.

## Integration boundaries

Existing source is not fully privacy-audited. Hawk names a personal service
endpoint, though credentials are read from Keychain and are not distributed.
Review personal URLs and workflows before making this repository public.

Secrets come from environment/Keychain. Personal configuration and runtime writes
must remain ignored, never publication-approved. Tests use temporary directories,
not real credentials. Several extensions still hard-code `~/.pi/agent`, even
though setup supports `--agent-dir`.

## Gondolin screenshot imports

`extensions/gondolin/attachments.ts` imports absolute PNG/JPEG/GIF/WebP paths
explicitly included in human terminal prompts (dragged images or Pi clipboard-image
paste). Shell-escaped, quoted, and raw paths with spaces are supported. The input
hook reads only those host files, checks image signatures, rejects final symlinks
and special files, and limits imports to 8 images, 20 MiB each, 40 MiB total per
prompt. It does not evaluate shell syntax or list/mount host folders. RPC and
extension-generated input never triggers host imports.

Each prompt gets a private `mktemp` directory inside the VM under
`/tmp/pi-attachments.*`; the prompt paths are rewritten only after all copies
succeed. Failures stop submission and restore idle editor input for retry.
Imported copies remain VM-local until VM destruction; no attachment bytes or
host-path mapping are saved in this repository. Images in persisted prompts
point to ephemeral VM paths, so reattach after a restart or `/reload`.
The existing `extensions/gondolin` resource includes the helper automatically;
there is no separate extension or resource to enable. Test with
`node --test extensions/tests/attachments.test.mjs`.

## Gondolin web app access

`extensions/gondolin/apps.ts` manages multiple intentional HTTP/WebSocket exposures per
VM. Gateways bind only to host `127.0.0.1` on OS-selected ports, so concurrent
sessions can reuse identical guest ports. Fixed-loopback readiness probes do not
follow redirects, read host credentials, or buffer response bodies. Host/Origin
and fetch-site checks reject cross-origin browser requests and DNS rebinding;
only approved Host-selected guest ports and the root route are allowed. This is not an app
authentication boundary against other local clients.

App URLs and routes remain in session memory, not repository configuration.
Tool results may record ephemeral URLs in the user's private Pi transcript.
Closing an app disables its Host mapping; closing all apps removes routes but leaves the SDK's idle gateway allocated and
does not terminate existing connections. Closed apps stay in the session inventory for re-exposure.
`/web kill <port>` and the panel’s confirmed kill action run the listener-termination helper
only inside the VM (TERM, then KILL); no host processes are inspected or signalled.
VM shutdown destroys the gateway and extra listeners.
The existing Gondolin resource deploys the helper and its README automatically.
See [the app guide](extensions/gondolin/README.md) for operation and limits.

## Local-only files

These stay on each computer, are ignored by Git, and must never be added to
`public-files.json`: `auth.json`, `settings.json`, `models.json` (live copy),
`mcp.json` (personal MCP servers, e.g. AbletonMCP), `sessions/`, `reports/`,
`hawk-reports/`, `audit-reports/` (private per-worktree Lizard metrics/fingerprints), `side-panels.json`, `models-store.json`, `sandbox.json` (host
sandbox approvals), `pulse-index.json` (/pulse cache), `bin/`, `install/`, `setup-backups/`, and `sounds/` files other than `Kalimba.mp3`.
