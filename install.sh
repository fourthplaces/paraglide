#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
TARGET_DIR="${HOME}/.local/bin"
TARGET="${TARGET_DIR}/paraglide"

mkdir -p "${TARGET_DIR}"

if [ "${1:-}" = "--uninstall" ]; then
  if [ -L "${TARGET}" ]; then
    rm "${TARGET}"
    echo "Removed ${TARGET}"
  fi
  exit 0
fi

BIN="${ROOT}/target/release/paraglide"
if [ ! -x "${BIN}" ]; then
  BIN="${ROOT}/target/debug/paraglide"
fi
if [ ! -x "${BIN}" ]; then
  cargo build --manifest-path "${ROOT}/Cargo.toml" --bin paraglide
  BIN="${ROOT}/target/debug/paraglide"
fi

ln -sf "${BIN}" "${TARGET}"
echo "Installed ${TARGET} -> ${BIN}"
