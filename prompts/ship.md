---
description: Commit outstanding changes and push, quickly and safely
---
Commit outstanding project changes with a descriptive message, then push the current branch to its configured upstream. This is explicit approval to both commit and push for this invocation only.

- Review repository instructions, status, diffs, and intended untracked files. Include relevant pre-existing work; exclude secrets, generated and local-only files. Stage explicit paths without discarding work.
- Run only required and focused checks; reuse passing checks for unchanged content. Keep hooks enabled; never use `--no-verify`.
- Use a normal, non-force push. Do not rewrite history, change Git configuration, or guess a missing/unclear upstream.
- Correct harmless command mistakes and continue. Stop for failed validation/hooks, permission denial, unclear scope/destination, or risks to data. Never push after a failed commit.
- If nothing needs committing, push any pending commits. Do not run deployment commands or offer follow-ups. Briefly report the commit, push, and checks.

Notes:
$ARGUMENTS
