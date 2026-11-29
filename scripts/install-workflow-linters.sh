#!/usr/bin/env bash
# Install the workflow linters scripts/audit-workflow-security.mjs runs (CLUB-7180): actionlint from its release
# tarball and zizmor from its manylinux wheel, both checked against pinned SHA-256s, onto a GitHub Actions
# runner's PATH. zizmor needs a Python with pip (actions/setup-python). scripts/lib/render.mjs pins the same
# versions, so the installer only writes the baseline with these tools.
set -euo pipefail

ACTIONLINT_VERSION=1.7.12
# sha256 of actionlint_1.7.12_linux_amd64.tar.gz, from the release's checksums.txt.
ACTIONLINT_SHA256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
ZIZMOR_VERSION=1.31.1
# sha256 of zizmor-1.31.1-py3-none-manylinux_2_28_x86_64.whl, from PyPI. The wheel has no dependencies.
ZIZMOR_SHA256=58e878eb2dbd2c6183c105e1ac28c14f7dd1eca44a783f1fe2a69647d012c410

dir="${RUNNER_TEMP:?run this on a GitHub Actions runner}/workflow-linters"
mkdir -p "$dir"
curl -sSfL -o "$dir/actionlint.tgz" \
  "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz"
echo "${ACTIONLINT_SHA256}  $dir/actionlint.tgz" | sha256sum -c -
tar -xzf "$dir/actionlint.tgz" -C "$dir" actionlint
echo "zizmor==${ZIZMOR_VERSION} --hash=sha256:${ZIZMOR_SHA256}" >"$dir/requirements.txt"
python -m pip install --disable-pip-version-check --no-input --require-hashes --only-binary :all: --no-deps \
  -r "$dir/requirements.txt"
echo "$dir" >>"${GITHUB_PATH:?run this on a GitHub Actions runner}"
