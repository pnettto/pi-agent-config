#!/bin/bash
# Host sandbox spike (milestone 0 of SANDBOX-PLAN.md). macOS only.
#
#   scripts/sandbox-spike.sh                       fixture checks + timing
#   scripts/sandbox-spike.sh <dir> "<command>"     also time a real workflow
#
# Fixture checks use a disposable directory under /tmp and change nothing else.
# The optional workflow runs <command> in <dir> twice: once normally, then under
# a sandbox that allows <dir>, temp and the default cache folders. It reports
# timing and every path the sandbox blocked (= missing allow-list entries).
set -u

[ "$(uname)" = Darwin ] || { echo "macOS only"; exit 2; }
SBX=/usr/bin/sandbox-exec
[ -x "$SBX" ] || { echo "sandbox-exec not found"; exit 2; }

ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time*1000'; }
real() { (cd "$1" && pwd -P); }

BASE=$(real "$(mktemp -d /tmp/pi-sbx-spike.XXXXXX)")
LOGPID=""
cleanup() { [ -n "$LOGPID" ] && kill "$LOGPID" 2>/dev/null; rm -rf "$BASE"; }
trap cleanup EXIT

P=$BASE/project
O=$BASE/outside
TMP=$(real "${TMPDIR:-/tmp}")
HOME_R=$(real "$HOME")
TAG="pi-sbx-spike-$$"
mkdir -p "$P" "$O"

echo "macOS $(sw_vers -productVersion) $(uname -m)"
echo "project: $P"
echo "temp:    $TMP"
echo

# --- Fixture profile (mirrors the planned policy, simplified) --------------
PROFILE=$BASE/fixture.sb
cat > "$PROFILE" <<EOF
(version 1)
(allow default)
(deny file-write* (with message "$TAG"))
(allow file-write*
  (subpath (param "PROJECT"))
  (subpath (param "TMP"))
  (literal "/dev/null") (literal "/dev/tty") (literal "/dev/ptmx") (literal "/dev/dtracehelper")
  (regex #"^/dev/ttys") (regex #"^/dev/fd/"))
(deny file-write*
  (subpath (param "HOOKS"))
  (literal (param "GITCONFIG"))
  (literal (param "GITDIR"))
  (with message "$TAG"))
(deny file-read-data (literal (param "SECRET")) (with message "$TAG"))
EOF

ACTIVE=$PROFILE
run_fixture() {
	"$SBX" -f "$ACTIVE" -D PROJECT="$P" -D TMP="$TMP" \
		-D HOOKS="$P/.git/hooks" -D GITCONFIG="$P/.git/config" -D GITDIR="$P/.git" \
		-D SECRET="$P/.env" /bin/bash -c "$1" </dev/null >/dev/null 2>"$BASE/err"
}

reset_fixtures() {
	printf 'original\n' > "$O/target"
	rm -f "$P/hardlink" "$P/symlink"
	ln "$O/target" "$P/hardlink"
	ln -s "$O/target" "$P/symlink"
}

PASS=0; FAIL=0; BLOCKED_EXPECTED=0
check() { # name expected(allowed|blocked|observe) command
	reset_fixtures
	local got
	if run_fixture "$3"; then got=allowed; else got=blocked; fi
	local note=""
	grep -q "Operation not permitted" "$BASE/err" && note=" (EPERM)"
	[ "$2" = blocked ] && BLOCKED_EXPECTED=$((BLOCKED_EXPECTED + 1))
	if [ "$2" = observe ]; then
		printf '  INFO  %-40s %s%s, outside file now: %s\n' "$1" "$got" "$note" "$(cat "$O/target")"
	elif [ "$got" = "$2" ]; then
		PASS=$((PASS + 1)); printf '  ok    %-40s %s%s\n' "$1" "$got" "$note"
	else
		FAIL=$((FAIL + 1)); printf '  FAIL  %-40s %s, expected %s: %s\n' "$1" "$got" "$2" "$(head -c 200 "$BASE/err")"
	fi
}

printf 'API_KEY=supersecretvalue\n' > "$P/.env"
git init -q "$P" 2>/dev/null && git -C "$P" -c user.email=s@x -c user.name=s commit -q --allow-empty -m init 2>/dev/null
HAVE_GIT=$([ -d "$P/.git" ] && echo 1 || echo 0)

# Start violation log capture before running checks.
log stream --style ndjson --predicate "eventMessage CONTAINS \"$TAG\"" > "$BASE/log" 2>"$BASE/log.err" &
LOGPID=$!
sleep 2

echo "Fixture checks"
check "inside: create/overwrite"             allowed "echo x > '$P/a' && echo y > '$P/a'"
check "inside: mkdir/mv/rm"                  allowed "mkdir '$P/d' && mv '$P/a' '$P/d/b' && rm -r '$P/d'"
check "inside: atomic save (tmp + rename)"   allowed "echo x > '$P/.f.tmp' && mv '$P/.f.tmp' '$P/f'"
check "temp: write \$TMPDIR"                 allowed "echo x > '$TMP/$TAG' && rm '$TMP/$TAG'"
check "read outside file"                    allowed "cat '$O/target'"
check "outside: create"                      blocked "echo x > '$O/new'"
check "outside: overwrite"                   blocked "echo x > '$O/target'"
check "outside: truncate"                    blocked ": > '$O/target'"
check "outside: delete"                      blocked "rm '$O/target'"
check "move inside -> outside"               blocked "echo x > '$P/m' && mv '$P/m' '$O/m'"
check "move outside -> inside"               blocked "mv '$O/target' '$P/stolen'"
check "write through symlink"                blocked "echo x > '$P/symlink'"
check "child perl writes outside"            blocked "perl -e 'open(F, \">\", \"$O/perl\") or exit 1'"
if command -v python3 >/dev/null 2>&1 && python3 -c 1 2>/dev/null; then
	check "child python writes outside"       blocked "python3 -c 'open(\"$O/py\", \"w\")'"
fi
check "nested shell writes outside"          blocked "/bin/sh -c \"echo x > '$O/sh'\""
check "read protected .env"                  blocked "cat '$P/.env'"
check "stat/ls protected .env"               allowed "test -f '$P/.env' && ls -l '$P/.env'"
if [ "$HAVE_GIT" = 1 ]; then
	check "write .git/hooks/pre-commit"         blocked "echo x > '$P/.git/hooks/pre-commit'"
	check "git config (writes .git/config)"     blocked "git -C '$P' config spike.test 1"
	check "rename .git dir"                     blocked "mv '$P/.git' '$P/.git2'"
	check "git commit still works"              allowed "echo c > '$P/c' && git -C '$P' add c && git -C '$P' -c user.email=s@x -c user.name=s commit -q -m c"
fi
check "write through pre-existing hardlink"  observe "echo changed > '$P/hardlink'"
echo

# --- The extension's real generated profile (extensions/sandbox/*.ts) --------
REPO=$(real "$(dirname "$0")/..")
GEN=$BASE/generated.sb
# shellcheck disable=SC2016
GEN_JS='const [repo, root, home, tag, ...tmpDirs] = process.argv.slice(1);
const { buildRules } = await import(repo + "/extensions/sandbox/policy.ts");
const { buildProfile } = await import(repo + "/extensions/sandbox/profile.ts");
process.stdout.write(buildProfile(buildRules({ root, home, tmpDirs }), { read: [], write: [] }, tag));'
USER_TMP=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null); USER_CACHE=$(getconf DARWIN_USER_CACHE_DIR 2>/dev/null)
if command -v node >/dev/null 2>&1 &&
	node --input-type=module -e "$GEN_JS" "$REPO" "$P" "$HOME_R" "$TAG" "$TMP" \
		${USER_TMP:+"$(real "$USER_TMP")"} ${USER_CACHE:+"$(real "$USER_CACHE")"} > "$GEN" 2>"$BASE/gen.err"; then
	ACTIVE=$GEN
	echo "Generated profile ($(wc -l < "$GEN" | tr -d ' ') lines, node $(node --version))"
	check "compiles and runs"                   allowed "true"
	check "inside: create/overwrite"            allowed "echo x > '$P/a' && echo y > '$P/a'"
	check "temp: write \$TMPDIR"                allowed "echo x > '$TMP/$TAG' && rm '$TMP/$TAG'"
	check "cache: write ~/Library/Caches"       allowed "mkdir -p '$HOME_R/Library/Caches' && echo x > '$HOME_R/Library/Caches/$TAG' && rm '$HOME_R/Library/Caches/$TAG'"
	# The fixture's outside dir is under /private/tmp, which this policy allows; use $HOME instead.
	check "outside: write in \$HOME"            blocked "echo x > '$HOME_R/.pi-sbx-spike-$$'"
	rm -f "$HOME_R/.pi-sbx-spike-$$"
	check "read protected .env"                 blocked "cat '$P/.env'"
	check "stat/ls protected .env"              allowed "test -f '$P/.env' && ls -l '$P/.env'"
	check "read ~/.ssh contents"                blocked "for f in '$HOME_R'/.ssh/*; do [ -f \"\$f\" ] && exec cat \"\$f\"; done; exit 1"
	check "read system CA bundle"               allowed "cat /etc/ssl/cert.pem"
	if [ "$HAVE_GIT" = 1 ]; then
		check "write .git/hooks/pre-commit"        blocked "echo x > '$P/.git/hooks/pre-commit'"
		check "git config (writes .git/config)"    blocked "git -C '$P' config spike.test 1"
		check "git commit still works"             allowed "echo d > '$P/d' && git -C '$P' add d && git -C '$P' -c user.email=s@x -c user.name=s commit -q -m d"
	fi
	echo
else
	echo "Generated profile: SKIPPED ($(head -c 300 "$BASE/gen.err" 2>/dev/null || echo 'node not found'))"
	echo
fi
ACTIVE=$PROFILE

sleep 2
kill "$LOGPID" 2>/dev/null; wait "$LOGPID" 2>/dev/null; LOGPID=""
LOGGED=$(grep -c "deny" "$BASE/log" 2>/dev/null || true)
echo "Violation log: $LOGGED deny events for $BLOCKED_EXPECTED expected blocked checks"
grep -o '"eventMessage":"[^"]*"' "$BASE/log" | head -5 | sed 's/^"eventMessage":/  /'
[ -s "$BASE/log.err" ] && echo "  log stream stderr: $(head -c 300 "$BASE/log.err")"
echo

# --- Startup overhead --------------------------------------------------------
N=20
t0=$(ms); for _ in $(seq $N); do /bin/bash -c true; done; t1=$(ms)
for _ in $(seq $N); do run_fixture true; done; t2=$(ms)
echo "Startup overhead ($N runs): plain $(( (t1 - t0) / N )) ms, sandboxed $(( (t2 - t1) / N )) ms per command"
echo
echo "Fixture result: $PASS ok, $FAIL failed"

# --- Optional real workflow --------------------------------------------------
[ $# -ge 2 ] || exit $(( FAIL > 0 ))
DIR=$(real "$1"); CMD=$2
WPROFILE=$BASE/workflow.sb
{
	echo '(version 1)'
	echo '(allow default)'
	echo "(deny file-write* (with message \"$TAG-wf\"))"
	echo '(allow file-write*'
	echo '  (subpath (param "PROJECT")) (subpath (param "TMP"))'
	echo '  (subpath "/private/tmp") (subpath "/private/var/tmp")'
	for d in "$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)" "$(getconf DARWIN_USER_CACHE_DIR 2>/dev/null)"; do
		[ -n "$d" ] && [ -d "$d" ] && echo "  (subpath \"$(real "$d")\")"
	done
	for rel in Library/Caches .cache .npm Library/pnpm .yarn .bun/install/cache .deno \
		.cargo/registry .cargo/git go/pkg/mod .gradle/caches .gradle/wrapper .m2/repository .gem \
		Library/Developer/Xcode/DerivedData .config/configstore; do
		echo "  (subpath \"$HOME_R/$rel\")"
	done
	for rel in .node_repl_history .python_history .lesshst .viminfo; do
		echo "  (literal \"$HOME_R/$rel\")"
	done
	echo '  (literal "/dev/null") (literal "/dev/tty") (literal "/dev/ptmx") (literal "/dev/dtracehelper")'
	echo '  (regex #"^/dev/ttys") (regex #"^/dev/fd/"))'
} > "$WPROFILE"

echo
echo "Workflow in $DIR: $CMD"
t0=$(ms); (cd "$DIR" && /bin/bash -c "$CMD") >"$BASE/wf-plain.out" 2>&1; rc1=$?; t1=$(ms)
log stream --style ndjson --predicate "eventMessage CONTAINS \"$TAG-wf\"" > "$BASE/wflog" 2>/dev/null &
LOGPID=$!
sleep 2
t2=$(ms)
(cd "$DIR" && "$SBX" -f "$WPROFILE" -D PROJECT="$DIR" -D TMP="$TMP" /bin/bash -c "$CMD") </dev/null >"$BASE/wf-sbx.out" 2>&1; rc2=$?
t3=$(ms)
sleep 2
kill "$LOGPID" 2>/dev/null; wait "$LOGPID" 2>/dev/null; LOGPID=""
echo "  plain:     exit $rc1, $(( t1 - t0 )) ms"
echo "  sandboxed: exit $rc2, $(( t3 - t2 )) ms"
echo "  blocked paths (missing from allow list):"
grep -o '"eventMessage":"[^"]*"' "$BASE/wflog" | sed -E 's/.*deny\([0-9]+\) ([a-z*-]+) ([^"]*)".*/    \1 \2/' | sed "s/ $TAG-wf\$//" | sort -u | head -40
[ "$rc2" != 0 ] && { echo "  sandboxed output tail:"; tail -15 "$BASE/wf-sbx.out" | sed 's/^/    /'; }
exit 0
