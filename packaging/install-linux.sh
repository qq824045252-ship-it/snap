#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN="${ROOT}/target/release/nshsnap"

if [[ ! -x "${BIN}" ]]; then
  echo "Building release binary..."
  (cd "${ROOT}" && cargo build --release)
fi

install -Dm755 "${BIN}" "${HOME}/.local/bin/nshsnap"
install -Dm644 "${ROOT}/packaging/dev.nshsnap.desktop"   "${HOME}/.local/share/applications/dev.nshsnap.desktop"

if [[ -f "${ROOT}/assets/icon.png" ]]; then
  install -Dm644 "${ROOT}/assets/icon.png"     "${HOME}/.local/share/icons/hicolor/256x256/apps/nshsnap.png"
fi

echo "Installed ~/.local/bin/nshsnap and dev.nshsnap.desktop"
echo "Suggested Hyprland binding:"
echo "  bind = SUPER SHIFT, S, exec, nshsnap --capture"
