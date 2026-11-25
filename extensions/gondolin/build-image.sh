#!/usr/bin/env bash
# Builds the pi-dev Gondolin guest image used by this extension.
#   ./build-image.sh            -> builds and tags pi-dev:latest
# Requires: brew install e2fsprogs qemu
set -euo pipefail
cd "$(dirname "$0")"
E2FSPROGS_PREFIX="$(brew --prefix e2fsprogs)"
export PATH="$E2FSPROGS_PREFIX/sbin:$PATH"

TAG="${1:-pi-dev:latest}"
OVERLAY="$PWD/image-overlay"

# Playwright is pure JS: stage it on the host and copy it into the rootfs
# (postBuild.commands would need Docker). It drives the Alpine chromium package.
rm -rf "$OVERLAY"
mkdir -p "$OVERLAY/usr/local/lib" "$OVERLAY/usr/local/bin"
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --prefix "$OVERLAY/usr/local/lib" \
	--no-save --no-package-lock --ignore-scripts --omit=dev playwright >/dev/null
rm -f "$OVERLAY/usr/local/lib/package.json"
ln -s ../lib/node_modules/playwright/cli.js "$OVERLAY/usr/local/bin/playwright"

# Gitleaks isn't packaged for Alpine; stage the static release binary for the
# repo's pre-commit/pre-push hooks. Pinned and checksum-verified.
GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080
GITLEAKS_TGZ="$(mktemp)"
curl -fsSL -o "$GITLEAKS_TGZ" \
	"https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION/gitleaks_${GITLEAKS_VERSION}_linux_arm64.tar.gz"
echo "$GITLEAKS_SHA256  $GITLEAKS_TGZ" | shasum -a 256 -c - >/dev/null
tar xzf "$GITLEAKS_TGZ" -C "$OVERLAY/usr/local/bin" gitleaks
rm -f "$GITLEAKS_TGZ"

# Universal, hash-verified Python wheels: no macOS virtualenv or native wheels.
# Build-time downloads only. An upgrade requires rebuilding this image.
python3 -I stage-lizard.py "$OVERLAY"

npx gondolin build --config image-config.json --tag "$TAG"
node smoke-audit.mjs "$TAG"
npx gondolin image ls
