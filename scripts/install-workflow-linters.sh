#!/usr/bin/env bash
# Install the workflow linters scripts/audit-workflow-security.mjs runs (CLUB-7180): actionlint from its release
# tarball and zizmor from its manylinux wheel, both checked against pinned SHA-256s, onto a GitHub Actions
# runner's PATH. zizmor needs a Python with pip (actions/setup-python). scripts/lib/render.mjs pins the same
# versions, so the installer only writes the baseline with these tools.
#
# The downloads go into their own folder, which the Governance security workflow restores from actions/cache keyed
# on this file's hash, so a cache hit makes no network call. A restored file is used only when it passes its pinned
# SHA-256 (one that fails is downloaded again), and the checksum checks below run on every file either way. A miss
# downloads with retries, so one dropped connection no longer fails the job (CLUB-11971).
set -euo pipefail

ACTIONLINT_VERSION=1.7.12
# sha256 of actionlint_1.7.12_linux_amd64.tar.gz, from the release's checksums.txt.
ACTIONLINT_SHA256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
ZIZMOR_VERSION=1.31.1
# sha256 of zizmor-1.31.1-py3-none-manylinux_2_28_x86_64.whl, from PyPI. The wheel has no dependencies.
ZIZMOR_SHA256=58e878eb2dbd2c6183c105e1ac28c14f7dd1eca44a783f1fe2a69647d012c410

dir="${RUNNER_TEMP:?run this on a GitHub Actions runner}/workflow-linters"
downloads="$dir/downloads"
mkdir -p "$downloads"

# cached FILE SHA256: whether a restored FILE passes its pinned checksum. One that fails is removed.
cached() {
  [ -f "$1" ] || return 1
  if echo "$2  $1" | sha256sum -c --status -; then
    echo "Using the cached ${1##*/}"
    return 0
  fi
  echo "::warning::The cached ${1##*/} fails its pinned SHA-256, so it is downloaded again."
  rm -f "$1"
  return 1
}

actionlint="$downloads/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz"
cached "$actionlint" "$ACTIONLINT_SHA256" ||
  curl -sSfL --retry 5 --retry-all-errors --retry-delay 5 --connect-timeout 20 -o "$actionlint" \
    "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz"
echo "${ACTIONLINT_SHA256}  $actionlint" | sha256sum -c -
tar -xzf "$actionlint" -C "$dir" actionlint
echo "zizmor==${ZIZMOR_VERSION} --hash=sha256:${ZIZMOR_SHA256}" >"$dir/requirements.txt"
cached "$downloads/zizmor-${ZIZMOR_VERSION}-py3-none-manylinux_2_28_x86_64.whl" "$ZIZMOR_SHA256" ||
  python -m pip download --disable-pip-version-check --no-input --retries 5 --timeout 30 \
    --require-hashes --only-binary :all: --no-deps --dest "$downloads" -r "$dir/requirements.txt"
# Installs only from the downloads folder; --require-hashes checks the wheel against the pinned SHA-256 again.
python -m pip install --disable-pip-version-check --no-input --no-index --find-links "$downloads" \
  --require-hashes --only-binary :all: --no-deps -r "$dir/requirements.txt"
echo "$dir" >>"${GITHUB_PATH:?run this on a GitHub Actions runner}"
