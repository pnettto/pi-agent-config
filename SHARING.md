# Sharing Pi configuration safely

This repository is `pnettto/pi-agent-config`. Its working tree can live directly at
`~/.pi/agent`. It starts with a fresh history; the original `pi-extensions` GitHub
repository is archived and points here. The previous local Git metadata is backed up outside
the agent directory under `~/.pi/pi-extensions-backup-*`.

## Layout and privacy

- `extensions/`: reusable extension source, helpers, and tests.
- `extensions/shared/panel.ts`: shared centered panel UI; `shared/PANELS.md` documents
  its design contract. These helpers use the existing shared resource, not separate
  auto-loaded extension entrypoints.
- `prompts/`: shared prompt templates, never generated reports or personal context.
- `defaults/settings.json`: selected safe defaults, NOT live settings.
- `defaults/keybindings.json`: shared shortcuts; local `keybindings.json` links here.
- `defaults/models.json`: DeepSeek provider template; copied only when `models.json` is missing.
- `themes/`: `pnetto-dark` / `pnetto-light` themes.
- `sounds/Kalimba.mp3`: self-made notification chime used by `notify.ts`.
- `AGENTS.md`: agent instructions for maintaining this repo.
- `scripts/pi-launcher.py`: tracked, pre-start home/depth guard for managed Pi.
- `scripts/manage-pi-launcher.py`: explicit launcher install/repair and read-only PATH check;
  replaced launchers are backed up privately in `setup-backups/`. `bin/` stays untracked.
- `scripts/test_pi_launcher.py`: isolated policy, release-switch, and repair tests.
- `resources.json`: explicit resources connected by setup; `launchers` are installed
  only with `--install-launcher` or the explicit launcher manager, never ordinary setup.
- `public-files.json`: exact files permitted in the Git index.

The root `.gitignore` denies everything by default and allows exact source paths.
New shared files must be added deliberately to BOTH `.gitignore` and
`public-files.json`. Never approve credentials, live settings, session transcripts,
reports, logs, caches, installed dependencies, or VM images. The only approved
audio is the self-made `sounds/Kalimba.mp3`.
Ignoring is not a security guarantee: tracked content still needs manual review.

## This computer

Edit shared files directly, then run `/reload` in Pi. Run
`python3 scripts/setup.py` for a preview and add `--apply` to connect resources and
install publication hooks. Setup supports a checkout at the agent directory or
an external source checkout. It never replaces conflicting files. With
`--adopt-identical`, identical existing files are backed up to ignored local
`setup-backups/` before linking.

For the optional startup guard, run `python3 scripts/manage-pi-launcher.py --apply`
(or setup with `--apply --install-launcher`). Run the manager with `--check` after
updates/reinstalls; repair with `--apply` if necessary. Normal Pi 1.5.2 managed
updates preserve this entry point; arbitrary future installers are not guaranteed.
See README for the location policy, `--no-vm` bypass, dependencies and limitations.

Live settings stay local: setup only fills missing defaults recursively. It never
copies local settings into defaults. Later changes to defaults do not override
existing values; apply those deliberately on each device.

## Another computer

See **[SETUP.md](SETUP.md)** for a copy-paste prompt that has pi do this for you.

Install Pi, Python 3, Git, and Gitleaks (`brew install gitleaks` on macOS).
If `~/.pi/agent` does not exist yet, clone directly:

```sh
git clone https://github.com/pnettto/pi-agent-config.git ~/.pi/agent
python3 ~/.pi/agent/scripts/setup.py
python3 ~/.pi/agent/scripts/setup.py --apply
```

If Pi has already created that directory, do NOT overwrite it. Clone into
`~/.pi/pi-agent-config` instead, then preview and apply setup there. Setup links
only approved resources into the existing agent directory and leaves private
files and unlisted extensions alone. Resolve any reported conflicts manually.

Authenticate to Pi and configure private integrations locally. Gondolin needs its
own dependencies, VM image, and supported host. macOS Keychain integrations are
not portable as-is. The notification chime `sounds/Kalimba.mp3` is self-made and
shipped with the repo. If `models.json` is missing, setup copies
`defaults/models.json` (DeepSeek; key read from `$DEEPSEEK_API_KEY`).

To sync: commit/push here, pull elsewhere, rerun setup, then `/reload`. Setup does
not automatically commit, push, or upload anything.

## Before publishing

Setup installs pre-commit and pre-push hooks. Both fail closed when Gitleaks is
missing or reports a finding. They validate exact approved paths, reject
symlinks/submodules, scan staged blobs rather than working files, and scan Git
history. Pre-push additionally checks historical paths. CI repeats checks after
upload; it is not a prevention boundary.

1. Review `git diff` and `git diff --cached` for confidential material.
2. Approve intended new source paths in `.gitignore` and `public-files.json`.
3. Run `python3 scripts/check-public.py --history` after staging.
4. Commit, review outgoing commits, and push normally. Do not bypass hooks or
   use unattended `/yolo` publishing in this repository.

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

## Local-only files

These stay on each computer, are ignored by Git, and must never be added to
`public-files.json`: `auth.json`, `settings.json`, `models.json` (live copy),
`mcp.json` (personal MCP servers, e.g. AbletonMCP), `sessions/`, `reports/`,
`hawk-reports/`, `side-panels.json`, `models-store.json`, `bin/`, `install/`,
`setup-backups/`, and `sounds/` files other than `Kalimba.mp3`.
