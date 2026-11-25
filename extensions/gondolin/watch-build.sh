#!/usr/bin/env bash
# Read-only macOS build monitor. Run in a second terminal; Ctrl+C stops it.
set -u

case "${1:-}" in
  --once) once=1 ;;
  '') once=0 ;;
  -h|--help)
    printf 'Usage: %s [--once]\nReports build processes and cache sizes every 5 seconds. Ctrl+C stops it.\n' "$0"
    exit 0 ;;
  *) printf 'Unknown option: %s\n' "$1" >&2; exit 2 ;;
esac

trap 'printf "\nMonitor stopped (build left running).\n"; exit 0' INT TERM
cache="$HOME/.cache/gondolin"
printf 'Read-only build monitor. Ctrl+C stops monitoring, not the build.\n'

while true; do
  printf '\n--- %s ---\n' "$(date '+%Y-%m-%d %H:%M:%S')"
  printf 'PID   ELAPSED   %%CPU   COMMAND\n'
  if processes=$(ps -axo pid,etime,%cpu,command 2>/dev/null); then
    printf '%s\n' "$processes" |
      grep -E '[b]uild-image.sh|[g]ondolin build|[s]tage-lizard.py|[s]moke-audit.mjs|[c]url.*gitleaks|[n]pm install' ||
      printf 'No matching build process. Check the original terminal for success/errors.\n'
  else
    printf 'Process inspection unavailable (permission denied or ps failed).\n'
  fi

  printf '\nCache disk usage (may stay unchanged during tests):\n'
  for directory in "$cache/build" "$cache/images"; do
    if [[ -d "$directory" ]]; then
      du -sh "$directory" 2>/dev/null || printf 'Could not measure %s\n' "$directory"
    else
      printf 'Not created yet: %s\n' "$directory"
    fi
  done
  printf '\nLatest ARM64 image tag (not proof that smoke tests passed):\n'
  tag="$cache/images/refs/pi-dev/latest/aarch64"
  if [[ -L "$tag" ]]; then
    ls -ldT "$tag"
  else
    printf 'No pi-dev:latest ARM64 tag yet.\n'
  fi

  [[ "$once" == 1 ]] && break
  sleep 5
done
