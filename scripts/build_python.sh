#!/usr/bin/env bash
# Build the PyInstaller sidecar binary of G-coordinator (python/sidecar.py).
# Run from the repository root: bash scripts/build_python.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VENV=".venv-build"
BINARIES_DIR="src-tauri/binaries"
PYTHON_VERSION="3.12"

# ---- Detect target triple ----
OS=$(uname -s)
ARCH=$(uname -m)

case "$OS" in
  Darwin)
    case "$ARCH" in
      arm64)  TRIPLE="aarch64-apple-darwin" ;;
      x86_64) TRIPLE="x86_64-apple-darwin"  ;;
      *) echo "Unsupported macOS arch: $ARCH"; exit 1 ;;
    esac
    ;;
  Linux)
    case "$ARCH" in
      x86_64)  TRIPLE="x86_64-unknown-linux-gnu" ;;
      aarch64) TRIPLE="aarch64-unknown-linux-gnu" ;;
      *) echo "Unsupported Linux arch: $ARCH"; exit 1 ;;
    esac
    ;;
  MINGW*|CYGWIN*|MSYS*)
    TRIPLE="x86_64-pc-windows-msvc"
    ;;
  *)
    echo "Unsupported OS: $OS"; exit 1 ;;
esac

echo "==> Target triple: $TRIPLE"

# ---- Create isolated build venv ----
echo "==> Creating build venv at $VENV"
uv venv "$VENV" --python "$PYTHON_VERSION" --clear

PYTHON="$VENV/bin/python"
if [[ "$OS" == MINGW* || "$OS" == CYGWIN* || "$OS" == MSYS* ]]; then
  PYTHON="$VENV/Scripts/python.exe"
fi

echo "==> Installing dependencies"
uv pip install --python "$PYTHON" \
  "gcoordinator==1.0.1" \
  "pyinstaller>=6.0"

# ---- Build ----
# gcoordinator ships data files (the OrcaSlicer printer index, the browser viewer,
# the guide) that PyInstaller does not find by itself: --collect-all takes them.
# Numpy and the other dependencies are imported by the user's scripts at run time,
# so they must be bundled even when sidecar.py does not import them directly.
NAME="gcoord-sidecar"
echo "==> Building $NAME from python/sidecar.py"

"$PYTHON" -m PyInstaller \
  --onefile \
  --noconfirm \
  --distpath dist-pyinstaller \
  --workpath build-pyinstaller \
  --specpath build-pyinstaller \
  --name "$NAME-$TRIPLE" \
  --collect-all gcoordinator \
  --hidden-import numpy \
  --hidden-import contourpy \
  --hidden-import msgpack \
  python/sidecar.py

mkdir -p "$BINARIES_DIR"
EXT=""
if [[ "$OS" == MINGW* || "$OS" == CYGWIN* || "$OS" == MSYS* ]]; then
  EXT=".exe"
fi
cp "dist-pyinstaller/$NAME-$TRIPLE$EXT" "$BINARIES_DIR/$NAME-$TRIPLE$EXT"
chmod +x "$BINARIES_DIR/$NAME-$TRIPLE$EXT"

echo ""
echo "==> Done. Binary written to $BINARIES_DIR/"
ls -lh "$BINARIES_DIR/"
