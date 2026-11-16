# Setting up another computer

Goal: `~/.pi/agent` itself becomes a checkout of `pnettto/pi-agent-config`, so
`AGENTS.md` is loaded and changes can be pushed/pulled between machines.

## Easiest: ask pi to do it

Install pi, start it anywhere, and paste:

```text
Set up this machine to use my shared pi config from github.com/pnettto/pi-agent-config
(branch main), with ~/.pi/agent itself becoming the git checkout. Follow its SETUP.md
and SHARING.md.

1. Prereqs: make sure git, python3 and gitleaks are installed (brew install gitleaks on macOS).
2. Back up first: create ~/.pi/pi-agent-config-backup-<timestamp>/ and MOVE (don't delete)
   into it: any existing ~/.pi/agent/.git, ~/.pi/agent/extensions/.git (old pi-extensions
   checkout), and any extension/prompt/theme files that differ from the repo versions.
   Never touch auth.json, settings.json, models.json, mcp.json, sessions/, reports/.
3. Convert in place: in ~/.pi/agent run git init -b main, add origin
   https://github.com/pnettto/pi-agent-config.git, fetch, `git reset origin/main`, show me
   `git status`, then `git checkout -- .` to restore repo files. Report any modified
   tracked files before overwriting them.
4. Run `python3 scripts/setup.py` (preview), show me conflicts, then
   `python3 scripts/setup.py --apply --adopt-identical`. For conflicting files (e.g.
   keybindings.json) show me the diff and ask which version wins.
5. Verify: `python3 scripts/check-public.py`, `node --test extensions/tests/*.test.mjs
   extensions/*/*.test.mjs`, and `git status` must be clean (private files ignored).
6. Tell me what's still manual: DEEPSEEK_API_KEY env var, pi login, macOS-Keychain-based
   integrations (Hawk), and Gondolin (cd extensions/gondolin && npm install && ./build-image.sh).
Don't commit or push anything during setup.
```

Then run `/reload` in pi.

## Manually

Fresh machine (no `~/.pi/agent` yet):

```sh
git clone https://github.com/pnettto/pi-agent-config.git ~/.pi/agent
python3 ~/.pi/agent/scripts/setup.py            # preview
python3 ~/.pi/agent/scripts/setup.py --apply
```

Existing `~/.pi/agent`: follow steps 2–5 of the prompt above yourself.

## Still manual on every machine

- `pi` login and `DEEPSEEK_API_KEY` in your shell environment.
- Keychain-based integrations (e.g. Hawk) are macOS-only and configured locally.
- Gondolin: `cd ~/.pi/agent/extensions/gondolin && npm install && ./build-image.sh`.
- Personal `mcp.json` (e.g. AbletonMCP) stays local; create it per machine.

## Day to day

- **Share a change:** ask pi to make it; `AGENTS.md` makes it update the allowlists
  and README, run the checks, commit, and push.
- **Pick up changes:** `cd ~/.pi/agent && git pull && python3 scripts/setup.py --apply`, then `/reload`.
- **Settings:** `settings.json` stays per machine. Setup only fills missing keys from
  `defaults/settings.json`; put shared preferences there deliberately.
