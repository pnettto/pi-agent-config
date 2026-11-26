import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]

def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT/'scripts'/name)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

check = load('check-public.py')
setup = load('setup.py')

class PublicTests(unittest.TestCase):
    def test_exact_allowlist(self):
        self.assertEqual(check.validate([('100644', 'safe')], {'safe'}), [])
        self.assertTrue(check.validate([('100644', 'auth.json')], {'safe'}))

    def test_policy_requires_a_canonical_string_list(self):
        self.assertEqual(check.parse_policy('["safe.md"]'), {'safe.md'})
        for data in ('{}', 'null', '[1]', '["../secret"]', '["/secret"]',
                     '[""]', '["./safe"]', 'not json'):
            with self.subTest(data=data), self.assertRaises(ValueError):
                check.parse_policy(data)

    def test_history_uses_each_commits_own_policy(self):
        replies = {('rev-list', '--all'): b'main\nprototype\n'}
        for commit, name in (('main', 'main.md'), ('prototype', 'prototype.md')):
            replies[('show', f'{commit}:public-files.json')] = json.dumps(
                ['public-files.json', name]).encode()
            replies[('ls-tree', '-r', '-z', commit)] = (
                f'100644 blob abc\tpublic-files.json\0'
                f'100644 blob def\t{name}\0').encode()
        with patch.object(check, 'git', side_effect=lambda *args: replies[args]):
            self.assertEqual(check.history_errors(), [])
            replies[('show', 'prototype:public-files.json')] = b'["public-files.json"]'
            self.assertEqual(check.history_errors(),
                             ['prototype: Not approved for publication: prototype.md'])

    def test_history_missing_or_invalid_policy_fails_closed(self):
        for failure in (subprocess.CalledProcessError(128, ['git', 'show']), b'{}'):
            def fake_git(*args):
                if args == ('rev-list', '--all'):
                    return b'oldcommit\n'
                if isinstance(failure, Exception):
                    raise failure
                return failure
            with self.subTest(failure=str(failure)), patch.object(check, 'git', side_effect=fake_git):
                errors = check.history_errors()
                self.assertEqual(len(errors), 1)
                self.assertIn('oldcommit:', errors[0])
                self.assertIn('public-files.json', errors[0])

    def test_history_rejects_approved_symlinks_and_submodules(self):
        for mode in ('120000', '160000'):
            replies = {
                ('rev-list', '--all'): b'commit\n',
                ('show', 'commit:public-files.json'): b'["safe"]',
                ('ls-tree', '-r', '-z', 'commit'): f'{mode} blob abc\tsafe\0'.encode(),
            }
            with self.subTest(mode=mode), patch.object(check, 'git', side_effect=lambda *args: replies[args]):
                self.assertEqual(check.history_errors(), ['commit: Symlink/submodule forbidden: safe'])

    def test_staged_policy_is_not_replaced_by_historical_approval(self):
        replies = {
            ('show', ':public-files.json'): b'["public-files.json"]',
            ('ls-files', '--stage', '-z'): b'100644 abc 0\tpublic-files.json\0'
                                        b'100644 def 0\tprototype.md\0',
        }
        with patch.object(check, 'git', side_effect=lambda *args: replies[args]), \
                patch.object(check, 'history_errors', return_value=[]), \
                patch('sys.argv', ['check-public.py', '--history', '--paths-only']):
            with self.assertRaisesRegex(SystemExit, 'Not approved for publication: prototype.md'):
                check.main()

    def test_secret_scans_keep_redaction_verbose_details_and_failure_blocking(self):
        replies = {
            ('show', ':public-files.json'): b'["safe.md"]',
            ('ls-files', '--stage', '-z'): b'100644 abc 0\tsafe.md\0',
            ('show', ':safe.md'): b'synthetic test content',
        }
        for fail in (False, True):
            failure = subprocess.CalledProcessError(1, ['gitleaks', 'dir']) if fail else None
            with self.subTest(fail=fail), \
                    patch.object(check, 'git', side_effect=lambda *args: replies[args]), \
                    patch.object(check.shutil, 'which', return_value='/synthetic/gitleaks'), \
                    patch.object(check.subprocess, 'run', side_effect=failure) as run, \
                    patch('sys.argv', ['check-public.py']), patch('builtins.print'):
                if fail:
                    with self.assertRaises(subprocess.CalledProcessError):
                        check.main()
                    self.assertEqual(run.call_count, 1)
                else:
                    check.main()
                    self.assertEqual(run.call_count, 2)
                    self.assertEqual(run.call_args_list[1].args[0][1], 'git')
                    self.assertIn('--log-opts=--all', run.call_args_list[1].args[0])
                for call in run.call_args_list:
                    self.assertEqual(call.args[0][0], 'gitleaks')
                    self.assertIn('--redact', call.args[0])
                    self.assertIn('--verbose', call.args[0])
                    self.assertTrue(call.kwargs['check'])

    def test_symlinks_and_submodules_rejected(self):
        for mode in ('120000', '160000'):
            self.assertTrue(check.validate([(mode, 'safe')], {'safe'}))

    def test_traversal_rejected(self):
        self.assertTrue(check.validate([('100644', '../safe')], {'../safe'}))

    def test_resources_are_explicit_and_present(self):
        approved = set(json.loads((ROOT/'public-files.json').read_text()))
        for kind, names in json.loads((ROOT/'resources.json').read_text()).items():
            for name in names:
                self.assertTrue((ROOT/name).exists(), name)
                if (ROOT/name).is_file():
                    self.assertIn(name, approved)

    def test_private_and_unknown_paths_are_ignored(self):
        paths = ['auth.json', 'settings.json', 'sessions/private.jsonl',
                 'hawk-reports/state.json', 'models-store.json', 'install/file',
                 'extensions/new-unreviewed.ts', 'extensions/deepseek-web.ts', 'extensions/yolo.ts', 'prompts/private.md',
                 'extensions/gondolin/node_modules/private.txt']
        result = subprocess.run(['git', '-C', str(ROOT), 'check-ignore', '--no-index', *paths],
                                capture_output=True, text=True, check=True)
        self.assertEqual(set(result.stdout.splitlines()), set(paths))

    def test_parallel_replaces_deepseek_deployment_resource(self):
        files = setup.source_files(ROOT)
        self.assertIn('extensions/parallel-web.ts', files)
        self.assertNotIn('extensions/deepseek-web.ts', files)

    def test_global_preferences_are_separate_from_project_instructions(self):
        files = setup.source_files(ROOT)
        global_content = files['AGENTS.md'][0].decode()
        self.assertEqual(global_content, (ROOT/'defaults/AGENTS.md').read_text())
        self.assertNotEqual(global_content, (ROOT/'AGENTS.md').read_text())
        self.assertNotIn('check-public.py', global_content)
        self.assertNotIn('pi-agent-config', global_content)
        self.assertNotIn('any message that ends in a question', global_content)
        self.assertIn('interpret the whole message', global_content)

    def test_discussion_prompt_aliases_share_instructions_and_deploy(self):
        files = setup.source_files(ROOT)
        canonical = (ROOT/'prompts/talk.md').read_text().split('---', 2)[2]
        self.assertIn('$ARGUMENTS', canonical)
        self.assertNotIn('Never offer follow-ups', canonical)
        self.assertIn('Offer useful follow-ups', canonical)
        self.assertIn('Discuss rather than execute', canonical)
        for name in ('talk', 'discuss', 'chat', 'brainstorm', 'ask'):
            path = f'prompts/{name}.md'
            with self.subTest(command=name):
                self.assertIn(path, files)
                content = files[path][0].decode()
                self.assertTrue(content.startswith('---\ndescription: '))
                self.assertEqual(content.split('---', 2)[2], canonical)

    def test_answer_style_prompts_are_short_approved_and_deployed(self):
        files = setup.source_files(ROOT)
        expected = {
            'nano': 'exactly one sentence',
            'sentence': 'exactly one sentence',
            'mini': 'one paragraph, or a short bullet list',
            'paragraph': 'one paragraph, or a short bullet list',
            'short': 'at most three paragraphs',
            'long': 'thorough, detailed answer',
            'expand': 'Expand on the topic being discussed',
        }
        bodies = {}
        for name, instruction in expected.items():
            with self.subTest(command=name):
                content = files[f'prompts/{name}.md'][0].decode()
                self.assertTrue(content.startswith('---\ndescription: '))
                body = content.split('---', 2)[2]
                self.assertIn(instruction, body)
                self.assertIn('$ARGUMENTS', body)
                self.assertIn('current topic if none is given', body)
                self.assertIn('for this reply', body)
                self.assertLess(len(body.split()), 65)
                bodies[name] = body
        self.assertEqual(bodies['nano'], bodies['sentence'])
        self.assertEqual(bodies['mini'], bodies['paragraph'])

    def test_default_style_allows_helpful_followups_without_execution(self):
        content = setup.source_files(ROOT)['AGENTS.md'][0].decode()
        self.assertIn('Talk to me like a person', content)
        self.assertIn('I can use `/expand`', content)
        self.assertIn('Offer useful follow-ups', content)
        self.assertNotIn('Never offer follow-ups', content)
        self.assertIn('wait for an explicit request before editing files', content)
        self.assertNotIn('or offer follow-ups', (ROOT/'prompts/ship.md').read_text())

    def test_ship_replaces_yolo_without_deployment_or_gate_bypasses(self):
        files = setup.source_files(ROOT)
        content = files['prompts/ship.md'][0].decode()
        self.assertIn('$ARGUMENTS', content)
        self.assertIn('explicit approval to both commit and push', content)
        self.assertIn('Do not run deployment commands', content)
        self.assertIn('never use `--no-verify`', content)
        self.assertIn('normal, non-force push', content)
        self.assertIn('reuse passing checks for unchanged content', content)
        self.assertIn('Stop on failed checks/commit', content)
        self.assertIn('permission denial, data risks, or unclear scope/upstream', content)
        self.assertIn('no history rewriting or Git configuration changes', content)
        self.assertIn('preserve unrelated work', content)
        self.assertLess(len(content.split()), 150)
        self.assertNotIn('extensions/yolo.ts', files)
        self.assertFalse((ROOT/'extensions/yolo.ts').exists())

    def test_source_allowlist_is_not_ignored(self):
        paths = json.loads((ROOT/'public-files.json').read_text())
        result = subprocess.run(['git', '-C', str(ROOT), 'check-ignore', '--no-index', *paths],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(result.stdout, '')


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root, self.agent = Path(tmp.name)/'repo', Path(tmp.name)/'agent'
        (self.root/'extensions/example').mkdir(parents=True)
        (self.root/'defaults').mkdir()
        (self.root/'defaults/AGENTS.md').write_text('instructions')
        (self.root/'AGENTS.md').write_text('project-only instructions')
        self.source = self.root/'extensions/example/index.ts'
        self.source.write_text('old')
        self.target = self.agent/'extensions/example/index.ts'
        (self.root/'extensions/example/private.txt').write_text('never deploy')
        (self.root/'resources.json').write_text('{"extensions": ["extensions/example"], "files": ["defaults/AGENTS.md"]}')
        (self.root/'public-files.json').write_text('["AGENTS.md", "defaults/AGENTS.md", "extensions/example/index.ts"]')

    def deploy(self, **kwargs):
        setup.deploy(self.root, self.agent, **kwargs)

    def test_preview_copy_and_repeat(self):
        self.deploy()
        self.assertFalse(self.agent.exists())
        self.agent.mkdir()
        settings = self.agent/'settings.json'
        settings.write_bytes(b'{ "privateValue": "local-only" }\n')
        self.deploy(apply=True)
        self.assertEqual(self.target.read_text(), 'old')
        self.assertFalse(self.target.is_symlink())
        self.assertFalse(self.target.with_name('private.txt').exists())
        self.assertEqual(settings.read_bytes(), b'{ "privateValue": "local-only" }\n')
        with patch.object(setup, 'atomic_write', side_effect=AssertionError('unexpected write')):
            self.deploy(apply=True)
        self.root.rename(self.root.with_name('moved'))
        self.assertEqual(self.target.read_text(), 'old')

    def test_global_instruction_source_migration_preserves_managed_target(self):
        self.agent.mkdir()
        target = self.agent/'AGENTS.md'
        target.write_text('legacy combined instructions')
        setup.save_state(self.agent, {'AGENTS.md': setup.fingerprint(setup.file_data(self.agent, 'AGENTS.md'))})
        self.deploy()
        self.assertEqual(target.read_text(), 'legacy combined instructions')
        self.deploy(apply=True)
        self.assertEqual(target.read_text(), 'instructions')
        self.assertNotIn('project-only', target.read_text())
        self.assertFalse((self.agent/'defaults').exists())

    def test_locally_edited_global_instructions_block_migration(self):
        self.deploy(apply=True)
        target = self.agent/'AGENTS.md'
        target.write_text('private local preferences')
        (self.root/'defaults/AGENTS.md').write_text('updated shared preferences')
        self.source.write_text('updated extension')
        with self.assertRaisesRegex(ValueError, 'AGENTS.md: managed file was edited locally'):
            self.deploy(apply=True)
        self.assertEqual(target.read_text(), 'private local preferences')
        self.assertEqual(self.target.read_text(), 'old')

    def test_web_provider_migration_prunes_old_entrypoint(self):
        old = 'extensions/deepseek-web.ts'
        new = 'extensions/parallel-web.ts'
        (self.root/old).write_text('legacy provider')
        (self.root/'resources.json').write_text(json.dumps({'extensions': [old], 'files': ['defaults/AGENTS.md']}))
        (self.root/'public-files.json').write_text(json.dumps(['AGENTS.md', 'defaults/AGENTS.md', old]))
        self.deploy(apply=True)
        self.assertTrue((self.agent/old).exists())
        (self.root/new).write_text('replacement provider')
        (self.root/old).unlink()
        (self.root/'resources.json').write_text(json.dumps({'extensions': [new], 'files': ['defaults/AGENTS.md']}))
        (self.root/'public-files.json').write_text(json.dumps(['AGENTS.md', 'defaults/AGENTS.md', new]))
        self.deploy()  # Preview doesn't remove the old tool or create the new one.
        self.assertTrue((self.agent/old).exists())
        self.assertFalse((self.agent/new).exists())
        self.deploy(apply=True)
        self.assertFalse((self.agent/old).exists())
        self.assertEqual((self.agent/new).read_text(), 'replacement provider')

    def test_ship_deployment_removes_managed_yolo(self):
        old, new = 'extensions/yolo.ts', 'prompts/ship.md'
        (self.root/old).write_text('old command')
        (self.root/'resources.json').write_text(json.dumps({'extensions': [old], 'files': ['defaults/AGENTS.md']}))
        (self.root/'public-files.json').write_text(json.dumps(['AGENTS.md', 'defaults/AGENTS.md', old]))
        self.deploy(apply=True)
        (self.root/old).unlink()
        (self.root/'prompts').mkdir()
        (self.root/new).write_text('commit and push')
        (self.root/'resources.json').write_text(json.dumps({'prompts': [new], 'files': ['defaults/AGENTS.md']}))
        (self.root/'public-files.json').write_text(json.dumps(['AGENTS.md', 'defaults/AGENTS.md', new]))
        self.deploy()
        self.assertTrue((self.agent/old).exists())
        self.assertFalse((self.agent/new).exists())
        self.deploy(apply=True)
        self.assertFalse((self.agent/old).exists())
        self.assertEqual((self.agent/new).read_text(), 'commit and push')

    def test_selected_moods_replace_old_managed_themes_without_touching_settings(self):
        old = ['themes/'+n+'.json' for n in ('aurora', 'ember', 'tide', 'paper')]
        (self.root/'themes').mkdir()
        for name in old:
            (self.root/name).write_text('{"legacy":true}')
        (self.root/'resources.json').write_text(json.dumps({'themes': old, 'files': ['defaults/AGENTS.md']}))
        (self.root/'public-files.json').write_text(json.dumps(['AGENTS.md', 'defaults/AGENTS.md'] + old))
        self.deploy(apply=True)
        private = b'{"theme":"pnetto-dark","private":"untouched"}\n'
        (self.agent/'settings.json').write_bytes(private)
        selected = json.loads((ROOT/'resources.json').read_text())['themes']
        for name in old:
            (self.root/name).unlink()
        for name in selected:
            (self.root/name).write_bytes((ROOT/name).read_bytes())
        (self.root/'resources.json').write_text(json.dumps({'themes': selected, 'files': ['defaults/AGENTS.md']}))
        (self.root/'public-files.json').write_text(json.dumps(['AGENTS.md', 'defaults/AGENTS.md'] + selected))
        self.deploy()
        self.assertTrue(all((self.agent/name).exists() for name in old))
        self.deploy(apply=True)
        self.assertTrue(all(not (self.agent/name).exists() for name in old))
        self.assertEqual(len(list((self.agent/'themes').glob('*.json'))), 23)
        self.assertEqual((self.agent/'settings.json').read_bytes(), private)
        self.assertTrue(set(old).isdisjoint(json.loads((ROOT/'public-files.json').read_text())))

    def test_adopt_upgrade_and_prune_preserving_local_file(self):
        self.target.parent.mkdir(parents=True)
        self.target.write_text('old')
        local = self.target.with_name('local.txt')
        local.write_text('keep')
        with self.assertRaisesRegex(ValueError, 'unmanaged'):
            self.deploy(apply=True)
        self.assertFalse((self.agent/'AGENTS.md').exists())
        self.deploy(apply=True, adopt=True)
        self.source.write_text('new')
        self.deploy(apply=True)
        self.assertEqual(self.target.read_text(), 'new')
        (self.root/'resources.json').write_text('{"files": ["defaults/AGENTS.md"]}')
        self.deploy(apply=True)
        self.assertFalse(self.target.exists())
        self.assertEqual(local.read_text(), 'keep')

    def test_local_edit_blocks_all_changes(self):
        self.deploy(apply=True)
        self.target.write_text('local edit')
        (self.root/'defaults/AGENTS.md').write_text('new instructions')
        (self.root/'resources.json').write_text('{"files": ["defaults/AGENTS.md"]}')
        with self.assertRaisesRegex(ValueError, 'edited locally'):
            self.deploy(apply=True)
        self.assertEqual(self.target.read_text(), 'local edit')
        self.assertEqual((self.agent/'AGENTS.md').read_text(), 'instructions')

    def test_symlinked_file_and_parent_refused(self):
        self.target.parent.mkdir(parents=True)
        self.target.symlink_to(self.source)
        with self.assertRaisesRegex(ValueError, 'symlinks'):
            self.deploy(apply=True, adopt=True)
        self.target.unlink()
        self.target.parent.rmdir()
        self.target.parent.symlink_to(self.source.parent, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symlinks'):
            self.deploy(apply=True)
        self.assertFalse((self.agent/setup.STATE).exists())

    def test_interrupted_apply_resumes_only_same_payload(self):
        write = setup.atomic_write

        def interrupt(path, *args):
            if path == self.target.resolve():
                raise OSError('interrupted')
            return write(path, *args)

        with patch.object(setup, 'atomic_write', side_effect=interrupt):
            with self.assertRaisesRegex(OSError, 'interrupted'):
                self.deploy(apply=True)
        self.assertTrue((self.agent/'AGENTS.md').exists())
        self.source.write_text('changed since interruption')
        with self.assertRaisesRegex(ValueError, 'same source'):
            self.deploy(apply=True)
        self.source.write_text('old')
        self.deploy(apply=True)
        self.assertEqual(self.target.read_text(), 'old')
        self.assertIsNone(setup.load_state(self.agent)[1])

    def test_in_place_deploy_refused(self):
        with self.assertRaisesRegex(ValueError, 'must be separate'):
            setup.deploy(self.root, self.root, apply=True)


class DependencyTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.agent = Path(tmp.name)/'agent'

    def make_extension(self, with_lock=False, with_modules=False):
        directory = self.agent/'extensions/gondolin'
        directory.mkdir(parents=True, exist_ok=True)
        (directory/'package.json').write_text('{"name": "x", "dependencies": {"@earendil-works/gondolin": "0.14.0"}}')
        if with_lock:
            (directory/'package-lock.json').write_text('{}')
        if with_modules:
            (directory/'node_modules').mkdir()
            (directory/'node_modules/.stub').write_text('')
        return directory

    def test_missing_dependencies_detected_and_installed(self):
        # No package.json at all: not a dependency extension.
        self.assertEqual(setup.missing_dependencies(self.agent), [])
        self.make_extension()
        # package.json present but no lockfile/node_modules: missing.
        self.assertEqual(setup.missing_dependencies(self.agent), ['extensions/gondolin'])
        # A lockfile but still empty/missing node_modules: still missing.
        self.make_extension(with_lock=True)
        self.assertEqual(setup.missing_dependencies(self.agent), ['extensions/gondolin'])
        # node_modules present and non-empty: satisfied.
        self.make_extension(with_lock=True, with_modules=True)
        self.assertEqual(setup.missing_dependencies(self.agent), [])

    def test_missing_dependencies_install_fallback(self):
        self.make_extension(with_lock=True)
        # Simulate npm ci failing and npm install succeeding without the network.
        def fake_run(cmd, **kwargs):
            self.assertIn('--no-audit', cmd)
            if cmd[1] == 'ci':
                raise setup.subprocess.CalledProcessError(1, cmd)
            # npm install path: pretend it materialized node_modules.
            (Path(kwargs['cwd'])/'node_modules').mkdir(exist_ok=True)
            (Path(kwargs['cwd'])/'node_modules/.installed').write_text('')
            return None
        with patch.object(setup.subprocess, 'run', side_effect=fake_run):
            failures = setup.install_dependencies(self.agent)
        self.assertEqual(failures, [])
        self.assertEqual(setup.missing_dependencies(self.agent), [])

    def test_missing_dependencies_no_npm(self):
        self.make_extension(with_lock=True)
        with patch.object(setup, 'find_npm', return_value=None):
            failures = setup.install_dependencies(self.agent)
        self.assertEqual([e for e, _ in failures], ['extensions/gondolin'])
        self.assertTrue(all(m for _, m in failures))


if __name__ == '__main__':
    unittest.main()
