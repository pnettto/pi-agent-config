"""Run with the pinned Python: python -I extensions/audit/runner.test.py."""
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("audit_worker", Path(__file__).with_name("runner.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="audit-python-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def write(self, name, content):
        p = self.root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf8")
        return p

    def worker(self, **kwargs):
        return module.Worker({"cwd": str(self.root), "operation": "scan", "scope": "full", **kwargs})

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args], stderr=subprocess.DEVNULL)

    def init(self):
        self.git("init")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-m", "fixture")

    def test_non_git_nested_ignore_and_readers(self):
        self.write(".gitignore", "ignore.py\n")
        self.write(".ignore", "hidden.ts\n")
        self.write("ignore.py", "invalid")
        self.write("hidden.ts", "invalid")
        self.write("nested/.gitignore", "skip.py\n")
        self.write("nested/skip.py", "invalid")
        self.write("nested/keep.py", "def many(a,b,c,d,e,f):\n    return a\n")
        self.write("node_modules/x.ts", "invalid")
        self.write("x.generated.ts", "invalid")
        self.write("notes.txt", "unsupported")
        self.write("code.ts", "function many(a,b,c,d,e,f) { return a; }")
        self.write("code.go", "package main\nfunc many(a int) int { if a > 0 { return a }; return 0 }")
        self.write("code.rs", "fn many(a: i32) -> i32 { if a > 0 { a } else { 0 } }")
        result = self.worker().run()
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["counts"]["analyzed"], 4)
        self.assertGreater(result["counts"]["unsupported"], 0)
        self.assertNotIn("nested/skip.py", result["fingerprints"])
        with self.assertRaisesRegex(ValueError, "requires Git"):
            self.worker(scope="changed")

    def test_missing_or_wrong_versions_fail_without_installation(self):
        with patch.object(module.importlib.metadata, "version", return_value="0"):
            with self.assertRaisesRegex(ValueError, "No installation was attempted"):
                self.worker().run()

    def test_file_size_is_partial_total_and_function_limits_fail(self):
        self.write("a.py", "def f():\n    return 1\n")
        result = self.worker(limits={"fileBytes": 3}).run()
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["counts"]["analyzed"], 0)
        with self.assertRaisesRegex(OverflowError, "Total source"):
            self.worker(limits={"totalBytes": 1}).run()
        self.write("b.py", "def b():\n    return 1\n")
        with self.assertRaisesRegex(OverflowError, "Function limit"):
            self.worker(limits={"functions": 1}).run()
        with self.assertRaisesRegex(ValueError, "Eligible file"):
            self.worker(limits={"files": 1}).run()

    def test_source_race_and_analyzer_diagnostic_are_partial(self):
        path = self.write("a.py", "def f():\n    return 1\n")
        w = self.worker()
        w.deps()
        analyze = w.lizard.analyze_file.analyze_source_code
        def mutate(name, text):
            value = analyze(name, text)
            path.write_text("def f():\n    return 2\n")
            return value
        with patch.object(w.lizard.analyze_file, "analyze_source_code", side_effect=mutate):
            result = w.run()
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any("source changed" in issue["reason"] for issue in result["issues"]))
        def diagnostic(name, text):
            sys.stderr.write("diagnostic, not source")
            return analyze(name, text)
        with patch.object(w.lizard.analyze_file, "analyze_source_code", side_effect=diagnostic):
            result = self.worker().run()
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["functions"], [])

    def test_unreadable_binary_and_symlink_paths_are_not_clean(self):
        self.write("a.py", "def f():\n    return 1\n")
        w = self.worker()
        with patch.object(w, "read", side_effect=PermissionError("denied")):
            self.assertEqual(w.run()["status"], "partial")
        (self.root / "a.py").write_bytes(b"a\0b")
        self.assertEqual(self.worker().run()["status"], "partial")
        (self.root / "alias.py").symlink_to(self.root / "a.py")
        self.assertEqual(self.worker().run()["status"], "partial")

    def test_git_trust_is_scoped_to_the_requested_worktree(self):
        self.init()
        result = self.worker().git(self.root, ["rev-parse", "--show-toplevel"])
        self.assertIn("safe.directory=" + str(self.root), result.args)
        self.assertNotIn("safe.directory=*", result.args)

    def test_git_clean_filters_cannot_execute_project_commands(self):
        self.init()
        self.write("a.py", "def f():\n    return 1\n")
        self.commit()
        sentinel = self.root / "filter-ran"
        self.write(".gitattributes", "*.py filter=audit\n")
        self.git("config", "filter.audit.clean", "touch " + str(sentinel))
        self.git("config", "filter.audit.process", "touch " + str(sentinel))
        self.git("config", "filter.audit.required", "true")
        self.write("a.py", "def f():\n    return 22\n")
        self.worker(scope="changed").run()
        self.assertFalse(sentinel.exists())

    def test_deadline_and_entry_limits(self):
        self.write("a.py", "pass\n")
        self.write("b.py", "pass\n")
        with self.assertRaisesRegex(ValueError, "entry limit"):
            self.worker(limits={"entries": 1}).run()
        w = self.worker()
        w.deadline = 0
        with self.assertRaises(TimeoutError):
            w.run()

    def test_git_conflict_and_worktree_identity(self):
        self.init()
        self.write("a.py", "def f():\n    return 1\n")
        self.commit()
        main = self.git("branch", "--show-current").decode().strip()
        self.git("checkout", "-b", "other")
        self.write("a.py", "def f():\n    return 2\n")
        self.commit()
        self.git("checkout", main)
        self.write("a.py", "def f():\n    return 3\n")
        self.commit()
        subprocess.run(["git", "-C", str(self.root), "merge", "other"], capture_output=True)
        result = self.worker(scope="changed").run()
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any("merge conflict" in issue["reason"] for issue in result["issues"]))
        self.git("merge", "--abort")
        with tempfile.TemporaryDirectory(prefix="audit-worktree-") as temp:
            worktree = Path(temp) / "separate"
            self.git("worktree", "add", "--detach", str(worktree))
            other = module.Worker({"cwd": str(worktree), "operation": "scan", "scope": "full"}).run()
            self.assertEqual(other["root"], str(worktree.resolve()))
            self.assertNotEqual(other["root"], str(self.root))


if __name__ == "__main__":
    unittest.main()
