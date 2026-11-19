"""Standard-library tests; no real Pi process, update, or VM is started."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('launcher', ROOT/'scripts/pi-launcher.py')
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.home = self.base/'user'
        self.project = self.home/'folder with spaces/project'
        self.project.mkdir(parents=True)

    def test_depth(self):
        self.assertFalse(launcher.allowed(self.home, self.home))
        self.assertFalse(launcher.allowed(self.project.parent, self.home))
        self.assertTrue(launcher.allowed(self.project, self.home))
        self.assertTrue(launcher.allowed(self.project/'.', self.home))

    def test_outside_and_ancestors(self):
        for path in (self.base, Path('/'), self.base/'user-other'):
            path.mkdir(exist_ok=True)
            with self.assertRaises(ValueError):
                launcher.allowed(path, self.home)

    def test_symlinks(self):
        (self.project/'escape').symlink_to(self.base)
        with self.assertRaises(ValueError):
            launcher.allowed(self.project/'escape', self.home)
        (self.project/'shallow').symlink_to(self.home)
        self.assertFalse(launcher.allowed(self.project/'shallow', self.home))
        (self.home/'alias').symlink_to(self.project)
        self.assertTrue(launcher.allowed(self.home/'alias', self.home))

    def test_hidden_and_missing(self):
        hidden = self.home/'.pi/agent'
        hidden.mkdir(parents=True)
        self.assertFalse(launcher.allowed(hidden.parent, self.home))
        self.assertTrue(launcher.allowed(hidden, self.home))
        with self.assertRaises(OSError):
            launcher.allowed(self.home/'missing/path', self.home)

    def test_option_bypass(self):
        for args in (['--no-vm'], ['hello', '--no-vm'], ['--model', 'x', '--no-vm']):
            self.assertTrue(launcher.bypass_requested(args))
        for args in ([], ['--', '--no-vm'], ['mention --no-vm'], ['--no-vm=false'],
                     ['--no-gondolin'], ['--system-prompt', '--no-vm'], ['-p', 'use --no-vm']):
            self.assertFalse(launcher.bypass_requested(args))

    def test_release_switch_and_fail_closed(self):
        agent = self.home/'.pi/agent'
        (agent/'bin').mkdir(parents=True)
        (agent/'bin/pi').symlink_to(ROOT/'scripts/pi-launcher.py')
        (agent/'install').mkdir()
        current = agent/'install/current-version'
        for version in ('1.0.0', '2.0.0'):
            executable = agent/f'install/releases/{version}/node_modules/.bin/pi'
            executable.parent.mkdir(parents=True)
            executable.write_text('#!/bin/sh\nexit 0\n')
            executable.chmod(0o755)
            current.write_text(version+'\n')
            with patch.object(sys, 'argv', [str(agent/'bin/pi'), '--version']), \
                 patch.object(launcher.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(self.home))), \
                 patch.object(Path, 'cwd', return_value=self.project), \
                 patch.object(os, 'execv') as execute, patch.dict(os.environ):
                launcher.main()
                self.assertEqual(execute.call_args.args[0], str(executable))
                self.assertEqual(os.environ['PI_MANAGED_INSTALL_ROOT'], str(agent/'install'))
        with patch.object(sys, 'argv', [str(agent/'bin/pi')]), \
             patch.object(launcher.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(self.home))), \
             patch.object(Path, 'cwd', return_value=self.home), patch.object(os, 'execv') as execute:
            self.assertEqual(launcher.main(), 1)
            execute.assert_not_called()
        current.write_text('../bad')
        with patch.object(sys, 'argv', [str(agent/'bin/pi'), '--no-vm']), patch.object(os, 'execv') as execute:
            self.assertEqual(launcher.main(), 1)
            execute.assert_not_called()
        # Missing tracked guard cannot fall through to the underlying Pi executable.
        (agent/'bin/pi').unlink()
        (agent/'bin/pi').symlink_to(self.base/'missing-guard')
        with self.assertRaises(FileNotFoundError):
            subprocess.run([str(agent/'bin/pi')], check=False)
        self.assertFalse((agent/'bin/pi').exists())

    def test_real_process_bypass_and_release_switch(self):
        agent = self.base/'managed'
        (agent/'bin').mkdir(parents=True)
        entry = agent/'bin/pi'
        entry.symlink_to(ROOT/'scripts/pi-launcher.py')
        (agent/'install').mkdir()
        for version in ('1.0.0', '2.0.0'):
            release = agent/f'install/releases/{version}/node_modules/.bin/pi'
            release.parent.mkdir(parents=True)
            release.write_text(f'#!/bin/sh\nprintf "{version}\\n"\n')
            release.chmod(0o755)
            (agent/'install/current-version').write_text(version+'\n')
            result = subprocess.run([str(entry), '--no-vm'], cwd='/', text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), version)
        for args in ([], ['--', '--no-vm'], ['--system-prompt', '--no-vm']):
            result = subprocess.run([str(entry), *args], cwd='/', text=True, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Location blocked', result.stderr)

    def test_install_repair(self):
        agent = self.home/'managed'
        (agent/'install').mkdir(parents=True)
        (agent/'install/current-version').write_text('1.0.0\n')
        command = [sys.executable, str(ROOT/'scripts/manage-pi-launcher.py'), '--agent-dir', str(agent)]
        subprocess.run(command+['--apply'], check=True, capture_output=True)
        self.assertEqual((agent/'bin/pi').resolve(), ROOT/'scripts/pi-launcher.py')
        subprocess.run(command+['--apply'], check=True, capture_output=True)
        (agent/'bin/pi').unlink()
        (agent/'bin/pi').write_text('replacement')
        subprocess.run(command+['--apply'], check=True, capture_output=True)
        self.assertEqual((agent/'bin/pi').resolve(), ROOT/'scripts/pi-launcher.py')
        self.assertEqual(len(list((agent/'setup-backups').glob('*/bin/pi'))), 1)


if __name__ == '__main__':
    unittest.main()
