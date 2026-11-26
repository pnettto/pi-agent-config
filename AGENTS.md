# pi-agent-config instructions

## Source and deployment

- The source checkout is `~/Development/pi-agent-config` (`github.com/pnettto/pi-agent-config`, branch `main`). `~/.pi/agent/` is the live Pi directory, not the checkout. If the checkout is missing, ask where it lives; do not edit deployed copies.
- Shared global preferences live in `defaults/AGENTS.md`, deployed as `~/.pi/agent/AGENTS.md`. This root file is project-only and must not be deployed.
- Make changes in the checkout, then run `./setup.sh preview` and `./setup.sh apply` (bare `./setup.sh` only previews). If the live directory is inaccessible, report the deployment blocker rather than creating a substitute inside the VM.

## Resource and publication checklist

When adding, changing, renaming, or removing an extension, prompt, theme, sound, default, or script:

1. Approve new/renamed files in BOTH `.gitignore` (`!/path`, plus `!/dir/` for new directories) and `public-files.json`; remove entries for deleted files. The root ignore policy denies everything else.
2. If the file should be deployed and is not covered by a resource directory, update `resources.json`.
3. Update the relevant table/layout in `README.md`; update `SHARING.md` if layout or privacy rules change.
4. After the whole change is ready, run `python3 scripts/check-public.py`. Report blockers; never bypass hooks with `--no-verify`.
5. Keep changes local unless explicitly asked to commit. Use a descriptive commit message and pass the Gitleaks hooks. Push to `origin main` only when separately authorized; completing work or committing does not authorize pushing.

## Never publish

Do not track local-only files: `auth.json`, `settings.json`, live `models.json`, `mcp.json`, `sessions/`, `reports/`, `hawk-reports/`, `side-panels.json`, `models-store.json`, `sandbox.json`, `pulse-index.json`, `bin/`, `install/`, `setup-backups/`, or any credentials/tokens.
