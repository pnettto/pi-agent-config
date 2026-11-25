"""Trusted, isolated audit worker. Invoked with python -I -c; never imports project code."""
import base64
import contextlib
import hashlib
import importlib.metadata
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time

VERSIONS = {"lizard": "1.17.31", "pathspec": "0.12.1", "pygments": "2.19.2"}
DEFAULTS = {"files": 5000, "fileBytes": 1048576, "totalBytes": 33554432,
            "entries": 100000, "functions": 20000, "seconds": 120}
THRESHOLDS = {"complexity": 15, "nloc": 80, "parameters": 5}
EXCLUDED = {".git", ".hg", ".svn", ".pi", ".claude", ".vscode", ".idea", ".zed",
            ".ssh", ".aws", ".gnupg", "node_modules", "vendor", "venv", ".venv",
            "__pycache__", ".cache", ".next", ".nuxt", "coverage", "dist", "build",
            "target", "out", "generated", "bower_components"}
SECRET = re.compile(r"^(\.env(?:\..*)?|\.dev\.vars|\.netrc|\.npmrc|id_(rsa|ed25519|ecdsa|dsa)(\.pub)?)$|\.(pem|key|p12|pfx)$", re.I)
GENERATED = re.compile(r"(\.min\.[^.]+|\.generated\.[^.]+|\.g\.(cs|go)|\.d\.ts|\.pb\.[^.]+)$", re.I)


def clean(value, limit=500):
    # Remove all terminal controls, including C1 OSC/CSI, and bidi overrides.
    return re.sub(r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]", "?", str(value))[:limit]


class Worker:
    def __init__(self, request):
        self.request = request
        self.filter_overrides = []
        self.limits = {**DEFAULTS, **request.get("limits", {})}
        for key, value in self.limits.items():
            if key not in DEFAULTS or not isinstance(value, int) or not 1 <= value <= DEFAULTS[key] * 4:
                raise ValueError("Invalid audit limit")
        self.deadline = time.monotonic() + self.limits["seconds"]
        self.issues = []
        self.issue_count = 0
        self.counts = {"unsupported": 0, "excluded": 0, "eligible": 0, "analyzed": 0}
        self.cwd = Path(request["cwd"]).resolve(strict=True)
        result = self.git(self.cwd, ["rev-parse", "--show-toplevel"], required=False)
        self.is_git = result.returncode == 0
        if not self.is_git and self.has_git_marker():
            raise ValueError("Git metadata is unavailable (possibly an unmounted worktree). Start Pi at an accessible worktree root; audit will not fall back to another scope.")
        self.root = Path(os.fsdecode(result.stdout[:-1])).resolve() if self.is_git else self.cwd
        self.scope = request.get("scope", "full")
        if self.scope not in ("full", "changed", "files"):
            raise ValueError("Invalid audit scope")
        if self.scope == "changed" and not self.is_git:
            raise ValueError("/audit changed requires Git; no scan was run")
        self.unborn = False
        self.entries = 0

    def has_git_marker(self):
        return any((base / ".git").exists() for base in (self.cwd, *self.cwd.parents))

    def tick(self):
        if time.monotonic() > self.deadline:
            raise TimeoutError("Audit timed out")

    def git(self, cwd, args, required=True, data=None):
        self.tick()
        # No shell, pager, hooks, external diff, textconv or fsmonitor commands.
        safe_root = next((base for base in (Path(cwd), *Path(cwd).parents) if (base / ".git").exists()), Path(cwd))
        cmd = ["/usr/bin/git", "--no-optional-locks", "-c", "safe.directory=" + str(safe_root), "-c", "core.fsmonitor=false",
               "-c", "core.hooksPath=/dev/null", *self.filter_overrides, "-C", str(cwd), *args]
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env.update({"GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C", "GIT_ATTR_NOSYSTEM": "1"})
        # Bound both streams while Git runs, not after unbounded disk spooling.
        import selectors
        import tempfile
        with tempfile.TemporaryFile() as input_file:
            if data is not None:
                input_file.write(data)
                input_file.seek(0)
            proc = subprocess.Popen(cmd, stdin=input_file, stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, env=env)
            out, err = bytearray(), bytearray()
            try:
                with selectors.DefaultSelector() as selector:
                    selector.register(proc.stdout, selectors.EVENT_READ, out)
                    selector.register(proc.stderr, selectors.EVENT_READ, err)
                    while selector.get_map():
                        self.tick()
                        for key, _ in selector.select(timeout=min(.1, max(.001, self.deadline - time.monotonic()))):
                            chunk = os.read(key.fileobj.fileno(), 65536)
                            if not chunk:
                                selector.unregister(key.fileobj)
                            else:
                                key.data.extend(chunk)
                                if len(out) > 8 * 1024 * 1024 or len(err) > 65536:
                                    raise ValueError("Git output limit exceeded")
                proc.wait(timeout=max(.01, self.deadline - time.monotonic()))
                result = subprocess.CompletedProcess(cmd, proc.returncode, bytes(out), bytes(err))
            except BaseException:
                proc.kill()
                proc.wait()
                raise
            finally:
                proc.stdout.close()
                proc.stderr.close()
        if required and result.returncode:
            raise ValueError("Git discovery failed: " + clean(result.stderr.decode("utf8", "replace")))
        return result

    def issue(self, path, reason):
        self.issue_count += 1
        if len(self.issues) < 1000:
            self.issues.append({"path": str(path), "reason": clean(reason)})

    def deps(self):
        # Only the image-owned pure-Python installation; -I ignores PYTHONPATH/cwd.
        if Path("/opt/pi-audit").is_dir():
            sys.path.insert(0, "/opt/pi-audit")
        try:
            for name, version in VERSIONS.items():
                if importlib.metadata.version(name) != version:
                    raise ValueError(name + " version mismatch")
            import lizard
            import pathspec
        except (ImportError, importlib.metadata.PackageNotFoundError, ValueError) as error:
            raise ValueError("Audit requires Lizard 1.17.31, pathspec 0.12.1 and Pygments 2.19.2. Rebuild the Gondolin image with extensions/gondolin/build-image.sh, or provide a compatible isolated local Python via PI_AUDIT_PYTHON. No installation was attempted.") from error
        self.lizard, self.pathspec = lizard, pathspec

    def allowed(self, rel):
        parts = Path(rel).parts
        if not parts or Path(rel).is_absolute() or ".." in parts:
            return False
        if any(part in EXCLUDED for part in parts) or SECRET.search(parts[-1]) or GENERATED.search(parts[-1]):
            return False
        base = self.root
        for index, part in enumerate(parts):
            base = base / part
            if base.is_symlink():
                self.issue(rel, "symlink skipped (including in-root symlinks)")
                return False
            if index < len(parts) - 1 and (base / ".git").exists():
                self.issue(rel, "nested repository/submodule skipped")
                return False
        return True

    def walk(self):
        # Gitignore semantics outside Git too, including nested .gitignore/.ignore.
        def visit(directory, inherited):
            self.tick()
            patterns = list(inherited)
            for name in (".gitignore", ".ignore"):
                config = directory / name
                if config.is_file() and not config.is_symlink():
                    if config.stat().st_size > 65536:
                        raise ValueError("Ignore file exceeds 64 KiB")
                    patterns.append((directory, self.pathspec.GitIgnoreSpec.from_lines(config.read_text(encoding="utf8").splitlines())))
            for item in sorted(directory.iterdir()):
                self.entries += 1
                if self.entries > self.limits["entries"]:
                    raise ValueError("Discovery entry limit exceeded")
                rel = item.relative_to(self.root).as_posix()
                if not self.allowed(rel):
                    self.counts["excluded"] += 1
                    continue
                is_dir = item.is_dir()
                ignored = False
                for base, spec in patterns:
                    check = spec.check_file(item.relative_to(base).as_posix() + ("/" if is_dir else ""))
                    if check.include is not None:
                        ignored = check.include
                if ignored:
                    self.counts["excluded"] += 1
                elif is_dir:
                    if (item / ".git").exists():
                        self.issue(rel, "nested repository/submodule skipped")
                    else:
                        yield from visit(item, patterns)
                else:
                    yield rel
        yield from visit(self.root, [])

    def discover(self):
        self.entries = 0
        self.deps()
        conflicts = set()
        if self.is_git:
            # Even name-only diff can invoke clean/process filters while hashing
            # worktree files. Disable every configured filter before any diff.
            configured = self.git(self.root, ["config", "--null", "--name-only", "--get-regexp", r"^filter\..*\.(clean|process|required)$"], required=False)
            if configured.returncode not in (0, 1):
                raise ValueError("Cannot safely inspect Git filters")
            self.filter_overrides = []
            for raw in configured.stdout.split(b"\0"):
                if raw:
                    key = os.fsdecode(raw)
                    self.filter_overrides.extend(["-c", key + ("=false" if key.endswith(".required") else "=")])
            head = self.git(self.root, ["rev-parse", "--verify", "HEAD"], required=False)
            self.unborn = head.returncode != 0
            conflicts = set(self.git(self.root, ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=U", "-z"]).stdout.split(b"\0"))
            if self.scope == "changed" and not self.unborn:
                raw = self.git(self.root, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", "HEAD", "--"]).stdout
                raw += self.git(self.root, ["ls-files", "--others", "--exclude-standard", "-z"]).stdout
            else:
                raw = self.git(self.root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).stdout
            paths = sorted({os.fsdecode(p) for p in raw.split(b"\0") if p})
            # --no-index also applies ignore rules to tracked files.
            if paths:
                ignored = self.git(self.root, ["check-ignore", "--no-index", "-z", "--stdin"], required=False,
                                   data=b"\0".join(os.fsencode(p) for p in paths) + b"\0")
                if ignored.returncode not in (0, 1):
                    raise ValueError("Git ignore discovery failed")
                excluded = {os.fsdecode(p) for p in ignored.stdout.split(b"\0") if p}
                paths = [p for p in paths if p not in excluded]
                self.counts["excluded"] += len(excluded)
        else:
            paths = list(self.walk())
        if len(paths) > self.limits["entries"]:
            raise ValueError("Discovery entry limit exceeded")
        if self.scope == "files":
            requested = self.request.get("paths", [])
            if not isinstance(requested, list) or not 1 <= len(requested) <= 5 or any(not isinstance(p, str) or len(p) > 4096 for p in requested):
                raise ValueError("Invalid verification paths")
            paths = [p for p in paths if p in requested]
        eligible = []
        for rel in paths:
            self.tick()
            if not self.allowed(rel):
                self.counts["excluded"] += 1
                continue
            item = self.root / rel
            if os.fsencode(rel) in conflicts:
                self.issue(rel, "unresolved merge conflict")
                continue
            if not item.exists():
                continue  # Deleted files, including old names in renames.
            if not item.is_file():
                self.issue(rel, "not a regular file (possibly a submodule)")
                continue
            if not self.lizard.get_reader_for(rel):
                self.counts["unsupported"] += 1
                continue
            eligible.append(rel)
        self.counts["eligible"] = len(eligible)
        if len(eligible) > self.limits["files"]:
            raise ValueError("Eligible file limit exceeded")
        return eligible

    def read(self, rel):
        # Reject symlinks at every component again; O_NOFOLLOW protects the leaf.
        if not self.allowed(rel):
            raise ValueError("Path became excluded")
        path = self.root / rel
        # Open each parent relative to an already-open directory, so a racing
        # directory symlink cannot cause even a transient outside-root read.
        directory = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            for part in Path(rel).parts[:-1]:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
                os.close(directory)
                directory = child
            fd = os.open(Path(rel).name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        finally:
            os.close(directory)
        try:
            before = os.fstat(fd)
            if not stat.S_ISREG(before.st_mode):
                raise ValueError("Not a regular file")
            if before.st_size > self.limits["fileBytes"]:
                raise ValueError("File size limit exceeded")
            with os.fdopen(fd, "rb", closefd=False) as stream:
                raw = stream.read(self.limits["fileBytes"] + 1)
            after = os.fstat(fd)
            if len(raw) > self.limits["fileBytes"] or (before.st_mtime_ns, before.st_size) != (after.st_mtime_ns, after.st_size):
                raise ValueError("File changed while reading or exceeded limit")
            if path.resolve() != path or path.stat().st_ino != before.st_ino:
                raise ValueError("Path changed while reading")
            return raw
        finally:
            os.close(fd)

    def run(self):
        identity = {"root": str(self.root), "git": self.is_git}
        if self.request.get("operation") == "identity":
            return identity
        if self.request.get("operation") not in ("scan", "snapshot"):
            raise ValueError("Invalid audit operation")
        paths = self.discover()
        fingerprints, functions = {}, []
        total = 0
        for rel in paths:
            self.tick()
            try:
                raw = self.read(rel)
                total += len(raw)
                if total > self.limits["totalBytes"]:
                    raise OverflowError("Total source byte limit exceeded")
                fingerprints[rel] = hashlib.sha256(raw).hexdigest()
                if self.request["operation"] == "scan":
                    if b"\0" in raw:
                        raise ValueError("Binary file")
                    code = raw.decode("utf-8-sig")
                    diagnostics = io.StringIO()
                    with contextlib.redirect_stderr(diagnostics), contextlib.redirect_stdout(diagnostics):
                        result = self.lizard.analyze_file.analyze_source_code(rel, code)
                    if diagnostics.getvalue():
                        raise ValueError("Lizard emitted a parse diagnostic")
                    for fun in result.function_list:
                        functions.append({"path": rel, "name": clean(fun.name, 240),
                                          "start": fun.start_line, "end": fun.end_line,
                                          "complexity": fun.cyclomatic_complexity,
                                          "nloc": fun.nloc, "parameters": fun.parameter_count})
                    if len(functions) > self.limits["functions"]:
                        raise OverflowError("Function limit exceeded")
                    self.counts["analyzed"] += 1
            except (OSError, ValueError, UnicodeError, IndexError, RecursionError) as error:
                self.issue(rel, "Non-UTF-8 source" if isinstance(error, UnicodeError) else type(error).__name__ + ": " + clean(error))
        # Detect changes both during analysis and in the discovered file set.
        for rel, digest in fingerprints.items():
            self.tick()
            try:
                if hashlib.sha256(self.read(rel)).hexdigest() != digest:
                    self.issue(rel, "source changed during scan")
            except (OSError, ValueError):
                self.issue(rel, "source became unavailable during scan")
        initial_counts = dict(self.counts)
        if self.discover() != paths:
            self.issue(".", "eligible file set changed during scan")
        self.counts = initial_counts
        return {**identity, "schema": 1, "scope": self.scope, "unborn": self.unborn,
                "analyzer": VERSIONS, "thresholds": THRESHOLDS,
                "fingerprints": fingerprints, "functions": functions,
                "counts": self.counts, "issues": self.issues, "issueCount": self.issue_count,
                "status": "partial" if self.issue_count else "complete"}


def main():
    try:
        if len(sys.argv) != 2 or len(sys.argv[1]) > 32768:
            raise ValueError("Invalid audit request")
        request = json.loads(base64.b64decode(sys.argv[1], validate=True))
        result = Worker(request).run()
        output = json.dumps(result, ensure_ascii=True, separators=(",", ":"))
        if len(output) > 8 * 1024 * 1024:
            raise ValueError("Audit output limit exceeded")
        print(output)
    except Exception as error:
        print(json.dumps({"error": clean(error)}))
        sys.exit(2)


if __name__ == "__main__":
    main()
