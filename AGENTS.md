# User instructions

## pi-agent-config repo

`~/.pi/agent/` is a git checkout of github.com/pnettto/pi-agent-config (branch `main`).
The root `.gitignore` denies everything by default; only approved files are tracked.

Whenever you add, change, rename, or remove an extension, prompt, theme, sound, default, or script there:

1. Approve new/renamed files in BOTH `.gitignore` (`!/path`, plus `!/dir/` for new directories) and `public-files.json`; remove entries for deleted files.
2. If it should be linked into the agent dir, update `resources.json`.
3. Update the extensions table / layout in `README.md` (and `SHARING.md` if the layout or privacy rules change).
4. Run `python3 scripts/check-public.py` and make sure the gitleaks hooks pass. Never bypass hooks (`--no-verify`).
5. Commit with a descriptive message and push to `origin main`.

Steps 4–5 (check, commit, push) happen once, after the whole feature or fix is finished and working — not after every intermediate edit. While still developing or debugging, keep changes local. If unsure whether the work is done, ask before committing. Once a feature is complete, don't consider it finished until the repo is pushed.

Never track or publish local-only files: `auth.json`, `settings.json`, live `models.json`, `mcp.json`, `sessions/`, `reports/`, `hawk-reports/`, `side-panels.json`, `models-store.json`, `bin/`, `install/`, `setup-backups/`, or any credentials/tokens.
