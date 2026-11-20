#!/usr/bin/env python3
"""Guard the managed Pi entry point before loading any Pi resources."""
import os
from pathlib import Path
import pwd
import re
import sys

# Pi 1.5.2 options which consume the following token, even if it is --no-vm.
# NOTE: keep in sync with the identical list in extensions/start-guard.ts.
VALUE_OPTIONS = set('''--provider --model --api-key --system-prompt
--append-system-prompt --name -n --session --session-id --fork --session-dir
--models --tools -t --exclude-tools -xt --thinking --export --extension -e
--skill --prompt-template --theme --mode --use-theme'''.split())


def bypass_requested(args):
    skip = False
    for arg in args:
        if skip:
            skip = False
            continue
        if arg == '--':
            break
        if arg == '--no-vm':
            return True
        if arg in VALUE_OPTIONS:
            skip = True
    return False


def allowed(cwd, home):
    # Use the account's actual home, not a caller-controlled HOME variable.
    relative = Path(cwd).resolve(strict=True).relative_to(Path(home).resolve(strict=True))
    return len(relative.parts) >= 2


def agent_directory(entry):
    path = Path(os.path.abspath(entry))
    agent = None
    for _ in range(40):
        if path.parent.name == 'bin':
            agent = path.parent.parent
        if not path.is_symlink():
            if agent is None:
                raise RuntimeError('Launch through the installed bin/pi entry point.')
            return agent
        target = Path(os.readlink(path))
        path = target if target.is_absolute() else path.parent / target
        path = Path(os.path.abspath(path))
    raise RuntimeError('Too many launcher symlinks.')


def main():
    try:
        if not bypass_requested(sys.argv[1:]):
            home = pwd.getpwuid(os.getuid()).pw_dir
            try:
                permitted = allowed(Path.cwd(), home)
            except (OSError, ValueError):
                permitted = False
            if not permitted:
                raise RuntimeError('Location blocked: start Pi inside your home at ~/folder/project or deeper, '
                                   'or explicitly use --no-vm. Symlinks use their real location.')
        agent = agent_directory(sys.argv[0])
        install = agent / 'install'
        version = (install / 'current-version').read_text().strip()
        if not re.fullmatch(r'[A-Za-z0-9_+.-]+', version) or version in ('.', '..'):
            raise RuntimeError('Invalid managed Pi version.')
        executable = install / 'releases' / version / 'node_modules/.bin/pi'
        if not executable.is_file() or not os.access(executable, os.X_OK):
            raise RuntimeError(f'Managed Pi executable is missing: {executable}')
        node_bin = Path(os.environ.get('XDG_DATA_HOME', str(Path.home() / '.local/share'))) / 'pi-node/current/bin'
        if (node_bin / 'node').is_file():
            os.environ['PATH'] = str(node_bin) + os.pathsep + os.environ.get('PATH', '')
        os.environ['PI_MANAGED_INSTALL_ROOT'] = str(install)
        os.execv(str(executable), [str(executable), *sys.argv[1:]])
    except (OSError, RuntimeError) as error:
        print(f'Pi launcher: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
