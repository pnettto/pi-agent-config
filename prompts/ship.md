---
description: Commit and push outstanding changes safely
---
Commit outstanding project changes with a descriptive message, then push the current branch to its configured upstream. This is explicit approval to both commit and push for this invocation only.

- Follow repository instructions; review and stage intended changes, including relevant pre-existing work. Exclude secrets and local-only/generated files; preserve unrelated work.
- Run required, focused checks; reuse passing checks for unchanged content. Keep hooks enabled; never use `--no-verify`.
- Use a normal, non-force push; no history rewriting or Git configuration changes. Stop on failed checks/commit, permission denial, data risks, or unclear scope/upstream.
- If there is nothing to commit, push pending commits. Do not run deployment commands. Briefly report results and checks.

$ARGUMENTS
