#!/usr/bin/env python3
"""Preview or copy approved shared resources into a separate Pi agent directory."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
STATE = '.pi-agent-config-state.json'
GROUPS = {'extensions', 'prompts', 'themes', 'sounds'}
ROOT_FILES = {'AGENTS.md', 'keybindings.json'}
# Extensions that carry a package.json and need node_modules installed in the
# live agent directory before Pi can load them.
DEPENDENCY_EXTENSIONS = ('extensions/gondolin',)


def rel(name):
    path = PurePosixPath(name)
    if not path.parts or path.is_absolute() or '..' in path.parts or str(path) != name:
        raise ValueError(f'Invalid relative path: {name!r}')
    return path


def target_name(name):
    parts = rel(name).parts
    if name not in ROOT_FILES and not (len(parts) > 1 and parts[0] in GROUPS):
        raise ValueError(f'Invalid deployment target: {name}')
    return name


def file_data(root, name):
    """Read a regular file without accepting symlinked targets or parents."""
    path = root
    parts = rel(name).parts
    for i, part in enumerate(parts):
        path = path / part
        try:
            mode = path.lstat().st_mode
        except FileNotFoundError:
            return None
        expected = stat.S_ISREG if i == len(parts) - 1 else stat.S_ISDIR
        if not expected(mode):
            raise ValueError(f'Not a regular file or directory (symlinks are not followed): {path}')
    return path.read_bytes(), bool(mode & stat.S_IXUSR)


def fingerprint(data):
    if data is None:
        return None
    payload, executable = data
    return f'{int(executable)}:{hashlib.sha256(payload).hexdigest()}'


def source_files(root):
    approved = set(json.loads((root/'public-files.json').read_text()))
    resources = json.loads((root/'resources.json').read_text())
    mapping = {}
    for group, entries in resources.items():
        if group == 'launchers':
            continue
        if group not in GROUPS | {'files'}:
            raise ValueError(f'Unknown resource group: {group}')
        for name in entries:
            parts = rel(name).parts
            if group == 'files':
                if name not in {'defaults/AGENTS.md', 'defaults/keybindings.json'}:
                    raise ValueError(f'Unsupported root resource: {name}')
                matches = [name] if name in approved else []
            else:
                if len(parts) < 2 or parts[0] != group:
                    raise ValueError(f'Invalid {group} resource: {name}')
                matches = sorted(p for p in approved if p == name or p.startswith(name + '/'))
            if not matches:
                raise ValueError(f'No approved files for resource: {name}')
            for source in matches:
                target = PurePosixPath(source).name if group == 'files' else source
                if target.casefold() in {p.casefold() for p in mapping}:
                    raise ValueError(f'Duplicate deployment target: {target}')
                mapping[target_name(target)] = source
    result = {}
    for dest, source in mapping.items():
        if source not in approved or (data := file_data(root, source)) is None:
            raise ValueError(f'Approved source file is missing: {source}')
        result[dest] = data
    return result


def load_state(agent):
    data = file_data(agent, STATE)
    if data is None:
        return {}, None
    state = json.loads(data[0])
    if not isinstance(state, dict) or set(state) != {'version', 'installed', 'pending'} or state['version'] != 1:
        raise ValueError('Unrecognized deployment state; inspect it before proceeding')
    installed, pending = state['installed'], state['pending']
    tables = [installed]
    if pending is not None:
        if not isinstance(pending, dict) or set(pending) != {'desired', 'before'}:
            raise ValueError('Invalid pending deployment')
        tables.extend([pending['desired'], pending['before']])
    for table in tables:
        if not isinstance(table, dict) or len({p.casefold() for p in table}) != len(table):
            raise ValueError('Invalid deployment path table')
        for name, digest in table.items():
            target_name(name)
            if pending is not None and table is pending['before'] and digest is None:
                continue
            if not isinstance(digest, str) or not re.fullmatch(r'[01]:[0-9a-f]{64}', digest):
                raise ValueError(f'Invalid deployment fingerprint: {name}')
    if pending is not None and set(pending['before']) != installed.keys() | pending['desired'].keys():
        raise ValueError('Incomplete pending deployment')
    return installed, pending


def atomic_write(path, data, executable=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix='.pi-agent-config-tmp-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            os.fchmod(stream.fileno(), 0o700 if executable else 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    finally:
        Path(temp).unlink(missing_ok=True)


def save_state(agent, installed, pending=None):
    state = {'version': 1, 'installed': installed, 'pending': pending}
    atomic_write(agent/STATE, (json.dumps(state, indent=2, sort_keys=True)+'\n').encode())


@contextmanager
def deployment_lock(agent, apply):
    if not apply:
        yield
        return
    agent.mkdir(parents=True, exist_ok=True)
    fd = os.open(agent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def find_npm(agent):
    """Pick an npm executable: Pi's bundled Node else PATH.

    The managed Pi install keeps its own Node under XDG_DATA_HOME; prefer it so
    native/optional dependencies match the runtime Pi actually uses.
    """
    data_home = Path(os.environ.get('XDG_DATA_HOME', Path.home()/'.local/share'))
    bundled = data_home/'pi-node/current/bin/npm'
    if bundled.is_file() and os.access(bundled, os.X_OK):
        return str(bundled)
    return shutil.which('npm')


def dependency_dir(agent, extension):
    return agent/extension


def installed_dependency(agent, extension):
    package = dependency_dir(agent, extension)/'package.json'
    try:
        data = json.loads(package.read_bytes())
    except (OSError, ValueError):
        return False
    return ('name' in data and 'dependencies' in data)


def missing_dependencies(agent):
    """Report which dependency-carrying extensions lack a usable install."""
    missing = []
    for extension in DEPENDENCY_EXTENSIONS:
        directory = dependency_dir(agent, extension)
        if not installed_dependency(agent, extension):
            continue
        lock = directory/'package-lock.json'
        node_modules = directory/'node_modules'
        if not lock.is_file() or not node_modules.is_dir() or not any(node_modules.iterdir()):
            missing.append(extension)
    return missing


def install_dependencies(agent):
    """Run `npm install` for dependency-carrying extensions.

    Prefers npm ci for reproducibility and falls back to npm install when the
    lockfile is incomplete. Returns a list of failures as (extension, message)
    tuples; it never raises, so the caller can report and continue.
    """
    npm = find_npm(agent)
    if not npm:
        return [(extension, 'npm not found; install Node.js or ensure the managed Pi install is present')
                for extension in missing_dependencies(agent)]
    failures = []
    for extension in missing_dependencies(agent):
        directory = dependency_dir(agent, extension)
        try:
            subprocess.run(
                [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
                cwd=str(directory), check=True, capture_output=True, text=True,
            )
            continue
        except subprocess.CalledProcessError:
            # Lockfile is incomplete or install scripts are required; fall back
            # to npm install which can resolve and run scripts.
            pass
        try:
            subprocess.run(
                [npm, 'install', '--no-audit', '--no-fund'],
                cwd=str(directory), check=True, capture_output=True, text=True,
            )
        except subprocess.CalledProcessError as error:
            failures.append((extension, error.stderr.strip() or error.stdout.strip() or str(error)))
    return failures


def deploy(root, agent, apply=False, adopt=False):
    if agent.is_symlink():
        raise ValueError('Agent directory must not be a symlink')
    root, agent = root.resolve(), agent.resolve()
    if agent == root or root in agent.parents or agent in root.parents:
        raise ValueError('Agent directory and source checkout must be separate')
    files = source_files(root)
    desired = {name: fingerprint(data) for name, data in sorted(files.items())}
    # Preflight even before creating a missing destination. Recheck under lock for writes.
    plan(agent, desired, adopt)
    with deployment_lock(agent, apply):
        installed, pending, before, actions = plan(agent, desired, adopt)
        for action, name in actions:
            print(f'{action} {name}')
        if not actions and pending is None:
            print('Shared resources already up to date.')
            return
        if not apply:
            print('Preview only; no files changed.')
            return
        if pending is None:
            save_state(agent, installed, {'desired': desired, 'before': before})
        for action, name in actions:
            if action in {'COPY', 'UPDATE', 'REMOVE'}:
                if fingerprint(file_data(agent, name)) != before[name]:
                    raise ValueError(f'Target changed during deployment: {name}')
                if action == 'REMOVE':
                    (agent/name).unlink()
                else:
                    atomic_write(agent/name, *files[name])
        save_state(agent, desired)
        print('Shared resources applied. Reload or restart Pi.')
        install_missing_dependencies(agent)


def install_missing_dependencies(agent):
    """Install any missing extension dependencies after a successful apply."""
    missing = missing_dependencies(agent)
    if not missing:
        print('Extension dependencies already installed.')
        return
    failures = install_dependencies(agent)
    for extension, message in failures:
        print(f'Failed to install dependencies for {extension}: {message}', file=sys.stderr)
    if failures:
        raise ValueError('extension dependency installation failed')
    print('Extension dependencies installed.')


def plan(agent, desired, adopt):
    installed, pending = load_state(agent)
    if pending is not None and pending['desired'] != desired:
        raise ValueError('Interrupted deployment: use the same source revision and working files to resume')
    names = sorted(installed.keys() | desired.keys())
    if len({name.casefold() for name in names}) != len(names):
        raise ValueError('Case-only renames of managed files require manual migration')
    before, actions, conflicts = {}, [], []
    for name in names:
        try:
            current = fingerprint(file_data(agent, name))
        except ValueError as error:
            conflicts.append(str(error))
            continue
        before[name] = current
        want, old = desired.get(name), installed.get(name)
        if pending is not None:
            if current == want:
                continue
            if current != pending['before'][name]:
                conflicts.append(f'{name}: changed since the interrupted deployment')
                continue
        elif old is not None and current not in {None, old}:
            conflicts.append(f'{name}: managed file was edited locally')
            continue
        elif old is None and current is not None:
            if adopt and current == want:
                actions.append(('ADOPT', name))
            else:
                conflicts.append(f'{name}: unmanaged file already exists')
            continue
        if current != want:
            actions.append(('REMOVE' if want is None else 'COPY' if current is None else 'UPDATE', name))
    if conflicts:
        raise ValueError('Deployment conflicts; nothing changed:\n  ' + '\n  '.join(conflicts))
    if installed != desired and not actions and pending is None:
        # A stale managed file may already be missing; retire its ownership entry.
        actions.append(('RECORD', STATE))
    return installed, pending, before, actions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['preview', 'apply', 'deps'], nargs='?', default='preview')
    parser.add_argument('--agent-dir', type=Path, default=os.environ.get('PI_CODING_AGENT_DIR') or Path.home()/'.pi/agent')
    parser.add_argument('--adopt-identical', action='store_true', help='take ownership of existing identical regular files')
    args = parser.parse_args()
    agent = args.agent_dir.expanduser()
    if args.command == 'deps':
        if args.adopt_identical:
            parser.error("`deps` takes no other flags")
        try:
            failures = install_dependencies(agent)
        except (OSError, ValueError) as error:
            parser.exit(1, f'Setup: {error}\n')
        if failures:
            for extension, message in failures:
                print(f'Failed to install dependencies for {extension}: {message}', file=sys.stderr)
            parser.exit(1)
        missing = missing_dependencies(agent)
        if missing:
            parser.exit(1, f'Setup: dependencies missing after install: {", ".join(missing)}\n')
        print('Extension dependencies installed.')
        return
    try:
        deploy(ROOT, agent, args.command == 'apply', args.adopt_identical)
    except (ValueError, OSError) as error:
        parser.exit(1, f'Setup: {error}\n')


if __name__ == '__main__':
    main()
