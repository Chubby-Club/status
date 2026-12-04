#!/bin/sh
# Optional npm postinstall: source archives have no local Git hooks to activate.
# Explicit install-git-hooks/verify-managed-install commands remain strict.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
if [ ! -e "$ROOT/.git" ]; then
  echo "Git metadata absent; no local hooks to install."
  exit 0
fi
exec node "$ROOT/scripts/install-git-hooks.mjs" "$ROOT" "$ROOT/scripts/git-hooks" "$@"
