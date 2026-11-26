# Deploying Pi configuration

Keep the source checkout separate from Pi’s live directory. Deployment needs
Python 3.8+ on macOS or Linux and does not call Git.

```sh
git clone https://github.com/pnettto/pi-agent-config.git ~/Development/pi-agent-config
cd ~/Development/pi-agent-config
./setup.sh preview
./setup.sh apply
```

Restart Pi (or `/reload` for updates that do not require a restart). To update,
pull in the checkout yourself, preview, and apply again. The installed files are
ordinary copies; the checkout need not stay in place for Pi to load them.
`--agent-dir PATH` overrides `PI_CODING_AGENT_DIR` and `~/.pi/agent`, primarily
for testing. Some extensions assume the default live directory at runtime.

## Instruction files

`defaults/AGENTS.md` supplies the global `~/.pi/agent/AGENTS.md`. The checkout's
root `AGENTS.md` applies only to this repository and is not deployed. Global
preferences and project maintenance rules are therefore kept separate.

For an existing managed installation, preview shows an update to the same live
`AGENTS.md` path; no manual move or state edit is needed. Locally edited managed
instructions still block deployment: review and back them up before resolving
the conflict. An interrupted apply must be completed with its original source
files before switching to this layout.

## Existing installation

Preview first. An identical regular file is only taken into management with
`--adopt-identical`. Back it up first if you might want it back. If a differing
file or a symlink is reported, review it and move it aside only after making a
backup. The installer never follows symlinked resource files or directories.

If `~/.pi/agent` is already the checkout, this is a separate, one-time migration:

1. Back up the old Git metadata, approved working files (including uncommitted
   and approved untracked work), and the existing keybindings link and target.
   Verify the backup and the separate checkout before changing anything live.
2. Close Pi. Review conflicts against the backup. Move only the backed-up legacy
   keybindings symlink and any reviewed, differing shared files (typically
   `AGENTS.md`) aside. Leave unrelated local files and dependencies alone.
3. From the new checkout, run `./setup.sh preview --adopt-identical`, then apply
   with the same flag if the preview is as expected. Verify the deployed files
   before moving the old `.git` outside `~/.pi/agent` for rollback. Keep the backup.
4. Restart Pi. Verify keybindings, extensions, and access to existing sessions.
   To roll back immediately, close Pi, restore the old Git metadata and reviewed
   files/link from backup, and remove the new deployment state after checking that
   no subsequent apply ran. Restore only affected files, not the directory.

No part of this migration requires moving or replacing the live directory.
Routine apply does not perform the migration or configure Git hooks.

## Local state and recovery

Authentication, live settings, live models, integrations and sessions are your
own. If starting fresh, review `defaults/settings.json` and opt in to the settings
you want. If you use DeepSeek and have no local `models.json`, review and copy
`defaults/models.json` there and set `DEEPSEEK_API_KEY` locally. Configure Hawk
credentials, MCP servers, and the Gondolin VM image separately. The optional
managed launcher is a separate tool; see [README.md](README.md).

Some extensions need `node_modules` installed into the live directory before Pi
can load them (currently `extensions/gondolin`). `setup.sh apply` detects when
these are missing and installs them automatically, so no separate step is
needed. Run `./setup.sh deps` to reinstall on demand. This uses `npm ci` for a
reproducible install (falling back to `npm install` when scripts or an
incomplete lockfile require it), preferring Pi's bundled Node when present and
otherwise `npm` from `PATH`. These dependencies are never tracked or published.

`.pi-agent-config-state.json` in the live directory records ownership. Do not edit
or delete it during normal use. Changed managed files block deployment rather than
being overwritten. Removed resources are pruned only if unchanged. No `unapply`
command is provided. If apply is interrupted, rerun it with the same source files
and target; the pending record lets it finish without guessing which writes landed.
If it reports a conflict, inspect the files before retrying. Do not deploy while Pi
or another process is editing the targeted files.
