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

## Git operations require explicit approval

- Keep all changes local by default, including completed features.
- Never commit or push unless I explicitly request that operation in the current conversation.
- Approval to create, save, implement, or finish something does not authorize committing or pushing.
- Permission to commit does not imply permission to push.
- When finished, summarize the changes and validation results.
- These rules override any instruction to automatically commit or push completed work.

## pi-agent-config repo

The source checkout of github.com/pnettto/pi-agent-config (branch `main`) lives at
`~/Development/pi-agent-config` on this machine. `~/.pi/agent/` is the live Pi
directory, not the source checkout. Make shared changes in the checkout, then
preview them with `./setup.sh preview` and deploy them with `./setup.sh apply`
(bare `./setup.sh` only previews). If the checkout is missing, ask where it
lives rather than editing the deployed copies. Its root `.gitignore` denies
everything by default; only approved files are tracked.

Whenever you add, change, rename, or remove an extension, prompt, theme, sound, default, or script in the checkout:

1. Approve new/renamed files in BOTH `.gitignore` (`!/path`, plus `!/dir/` for new directories) and `public-files.json`; remove entries for deleted files.
2. If it should be deployed and is not already covered by a resource directory, update `resources.json`.
3. Update the extensions table / layout in `README.md` (and `SHARING.md` if the layout or privacy rules change).
4. Run `python3 scripts/check-public.py` after the whole feature or fix is finished and working, not after every intermediate edit. Report any validation blockers; never bypass hooks (`--no-verify`).
5. Leave changes local and summarize the work and validation results. Commit only when explicitly requested, using a descriptive message and passing the Gitleaks hooks. Push to `origin main` only when separately authorized; a request to commit alone is not permission to push.

If the user says `do wave 1`, `do lane A`–`E`, `do wave 3` or `plan status`, it
refers to `VISUAL-PLAN.md` in this repo: read it fully and follow only that section.

Completed work does not require a commit or push. The explicit-approval rules above apply to all repository changes, including documentation.

Never track or publish local-only files: `auth.json`, `settings.json`, live `models.json`, `mcp.json`, `sessions/`, `reports/`, `hawk-reports/`, `side-panels.json`, `models-store.json`, `sandbox.json`, `pulse-index.json`, `bin/`, `install/`, `setup-backups/`, or any credentials/tokens.
