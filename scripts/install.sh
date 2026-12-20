#!/usr/bin/env sh
set -eu

# scripts/install.sh: Download, verify SHA-256, and install the Crux VS Code extension on Linux/macOS.

VERSION="${CRUX_VSCODE_VERSION:-0.1.0}"
if [ -n "${CRUX_VSCODE_REPO:-}" ]; then
  BASE_URL="${CRUX_VSCODE_REPO}"
elif [ "${VERSION}" = "latest" ]; then
  BASE_URL="https://github.com/Crux-Lang/vscode-crux/releases/latest/download"
else
  BASE_URL="https://github.com/Crux-Lang/vscode-crux/releases/download/v${VERSION}"
fi
VSIX="crux-lang-${VERSION}.vsix"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

curl --proto '=https' --tlsv1.2 -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
if [ "${VERSION}" = "latest" ]; then
  VSIX="$(awk '$2 ~ /^\*?crux-lang-.*\.vsix$/ { sub(/^\*/, "", $2); print $2; exit }' "${TMP_DIR}/SHA256SUMS.txt")"
fi
EXPECTED="$(awk -v f="${VSIX}" '$2 == f || $2 == ("*" f) { print $1; exit }' "${TMP_DIR}/SHA256SUMS.txt")"
if [ -z "${EXPECTED}" ]; then
  echo "error: ${VSIX} missing from SHA256SUMS.txt (fail-closed)" >&2
  exit 1
fi

curl --proto '=https' --tlsv1.2 -fsSL "${BASE_URL}/${VSIX}" -o "${TMP_DIR}/${VSIX}"
if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "${TMP_DIR}/${VSIX}" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL="$(shasum -a 256 "${TMP_DIR}/${VSIX}" | awk '{print $1}')"
else
  echo "error: sha256sum or shasum required" >&2
  exit 1
fi
if [ "${ACTUAL}" != "${EXPECTED}" ]; then
  echo "error: SHA-256 mismatch for ${VSIX}" >&2
  exit 1
fi
echo "[PASS] Verified SHA-256 for ${VSIX}"

CODE_CLI="${VSCODE_CLI:-}"
if [ -z "${CODE_CLI}" ]; then
  for cand in code code-insiders codium cursor; do
    if command -v "${cand}" >/dev/null 2>&1; then
      CODE_CLI="${cand}"
      break
    fi
  done
fi
if [ -z "${CODE_CLI}" ]; then
  echo "error: VS Code CLI ('code') not found in PATH" >&2
  exit 1
fi

"${CODE_CLI}" --install-extension "${TMP_DIR}/${VSIX}" --force
echo "[PASS] Installed Crux Language Support (${VERSION}) into VS Code"
