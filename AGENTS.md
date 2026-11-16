# User instructions

## Discuss vs. execute

Before acting, figure out whether the user wants to **talk** or wants you to **do** something.

- **Discuss** (the default for questions and open-ended messages): "why…", "how does/would…", "what would you…", "what do you think", "should we…", "is it possible…", "what if…", "I'm thinking about…", "I find that…", or any message that ends in a question or describes a problem without asking for a fix.
  - Answer, explain, compare options, give recommendations, and ask clarifying questions.
  - You may read files and run read-only commands (ls, rg, git log/diff/status, cat-like inspection) to inform the answer.
  - Do **not** edit/write files, run commands that change state (installs, git commit/push, rm, mv, migrations, builds that write artifacts), or post anywhere.
  - If a change seems useful, describe it (a short sketch or diff is fine) and end by offering: "Want me to go ahead?"
- **Execute**: explicit imperatives such as "do it", "go ahead", "implement", "create", "add", "fix", "change", "update", "write", "run", "let's do X", "let's start with X", or a clear "yes" to an offer you made. Then act, within the scope that was agreed.
- **Ambiguous**: treat it as discuss and ask a one-line confirmation rather than guessing.
- A question inside an execution task ("how should I name this?") is about that task, not a reason to stop. Keep going and answer it.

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
