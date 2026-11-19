#!/usr/bin/env python3
"""Check, preview, or explicitly install/repair the guarded managed Pi launcher."""
import argparse
import json
from pathlib import Path
import shutil
import time

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / json.loads((ROOT/'resources.json').read_text())['launchers'][0]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--agent-dir', type=Path, default=Path.home()/'.pi/agent')
    p.add_argument('--apply', action='store_true', help='back up an existing launcher, then install the guard')
    p.add_argument('--check', action='store_true', help='read-only check of installed launcher and PATH entry point')
    args = p.parse_args()
    if args.check and args.apply:
        p.error('--check is read-only and cannot be combined with --apply')
    if not SOURCE.is_file() or ROOT not in SOURCE.resolve().parents:
        p.error('Tracked launcher source is missing or outside this checkout.')
    agent = args.agent_dir.expanduser().resolve()
    target = agent/'bin/pi'
    installed = target.is_symlink() and target.resolve() == SOURCE
    if args.check:
        command = shutil.which('pi')
        healthy = installed and bool(command) and Path(command).resolve() == SOURCE
        print('Guarded Pi launcher: ' + ('OK' if healthy else 'NOT ACTIVE; run this script with --apply and check PATH'))
        return 0 if healthy else 1
    if installed:
        print(f'Already guarded: {target}')
        return 0
    print(f'LINK {target} -> {SOURCE}')
    if not args.apply:
        print('Preview only. Use --apply to back up the existing launcher and install.')
        return 0
    if not (agent/'install/current-version').is_file():
        p.error('Managed Pi installation not found; install managed Pi first.')
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() or target.is_symlink():
        backup = agent/'setup-backups'/str(time.time_ns())/'bin/pi'
        backup.parent.mkdir(parents=True)
        target.rename(backup)
        print(f'BACKUP {backup}')
    temporary = target.with_name('pi.guard.tmp')
    try:
        temporary.symlink_to(SOURCE)
        temporary.replace(target)
    finally:
        if temporary.is_symlink():
            temporary.unlink()
    print('Installed. Run this script with --check to verify PATH.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
