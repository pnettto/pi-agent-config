#!/usr/bin/env python3
"""Validate index/commit paths, then scan staged content and full Git history."""
import argparse
import json
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args])

def parse_policy(data):
    """Require an explicit file list; never treat a JSON object as an allowlist."""
    try:
        names = json.loads(data)
    except (ValueError, UnicodeError) as error:
        raise ValueError('Invalid public-files.json: expected a JSON list of file paths') from error
    if not isinstance(names, list) or any(not isinstance(name, str) for name in names):
        raise ValueError('Invalid public-files.json: expected a JSON list of file paths')
    for name in names:
        path = PurePosixPath(name)
        if not path.parts or path.is_absolute() or '..' in path.parts or str(path) != name:
            raise ValueError('Invalid public-files.json: unsafe or non-canonical file path')
    return set(names)


def history_errors():
    """Judge each commit against its own policy, not another branch's index."""
    errors = []
    for commit in git('rev-list', '--all').decode().splitlines():
        try:
            allowed = parse_policy(git('show', f'{commit}:public-files.json'))
        except subprocess.CalledProcessError:
            errors.append(f'{commit[:12]}: Missing or unreadable public-files.json')
            continue
        except ValueError as error:
            errors.append(f'{commit[:12]}: {error}')
            continue
        entries = []
        for record in filter(None, git('ls-tree', '-r', '-z', commit).decode().split('\0')):
            meta, name = record.split('\t', 1)
            entries.append((meta.split()[0], name))
        errors += [f'{commit[:12]}: {error}' for error in validate(entries, allowed)]
    return errors


def validate(entries, allowed):
    errors = []
    for mode, name in entries:
        path = PurePosixPath(name)
        if name not in allowed:
            errors.append(f'Not approved for publication: {name}')
        if mode not in ('100644', '100755'):
            errors.append(f'Symlink/submodule forbidden: {name}')
        if path.is_absolute() or '..' in path.parts:
            errors.append(f'Unsafe path: {name}')
    return errors

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--paths-only', action='store_true', help='diagnostic only; NOT a complete publication check')
    p.add_argument('--history', action='store_true', help='also validate every commit reachable from refs')
    args = p.parse_args()
    # Use the staged policy, not an unstaged modification to it.
    try:
        allowed = parse_policy(git('show', ':public-files.json'))
    except (subprocess.CalledProcessError, ValueError) as error:
        raise SystemExit('Missing or invalid staged public-files.json') from error
    records = git('ls-files', '--stage', '-z').decode().split('\0')
    entries = []
    errors = []
    for record in filter(None, records):
        meta, name = record.split('\t', 1)
        mode, _, stage = meta.split()
        entries.append((mode, name))
        if stage != '0':
            errors.append(f'Unmerged file: {name}')
    errors += validate(entries, allowed)
    if args.history:
        errors += history_errors()
    if errors:
        raise SystemExit('\n'.join(errors))
    if args.paths_only:
        print('Path checks passed ONLY; secret scanning was not run.')
        return
    if not shutil.which('gitleaks'):
        raise SystemExit('BLOCKED: install Gitleaks (macOS: brew install gitleaks). No scan was performed.')
    with tempfile.TemporaryDirectory(prefix='pi-public-scan-') as tmp:
        # Materialize index blobs, never scan a different worktree version.
        for _, name in entries:
            dest = Path(tmp)/name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(git('show', ':'+name))
        subprocess.run(['gitleaks', 'dir', '--redact', '--verbose', tmp], check=True)
    subprocess.run(['gitleaks', 'git', '--redact', '--verbose', '--log-opts=--all', str(ROOT)], check=True)
    print('Public checks passed. Still review the diff for confidential prose and personal details.')

if __name__ == '__main__':
    main()
