#!/usr/bin/env bash
set -euo pipefail

VENV_DIR="${GFLOW_VENV_DIR:-.venv-gflow}"
GFLOW_VERSION="0.108.0"
WHEEL_NAME="gflow_cli-0.108.0-py3-none-any.whl"
EXPECTED_SHA256="ea8345690428564ae350d1450c6c46b4a3b242e2f2486a2691d02c84a2e5d636"

if [ -x /usr/bin/python3 ]; then
  PYTHON_BIN="/usr/bin/python3"
else
  PYTHON_BIN="$(command -v python3)"
fi

if [ ! -d "$VENV_DIR" ]; then
  if "$PYTHON_BIN" -c "import ensurepip" >/dev/null 2>&1; then
    "$PYTHON_BIN" -m venv "$VENV_DIR"
  else
    "$PYTHON_BIN" -m venv --without-pip "$VENV_DIR"
  fi
fi

TARGET_PY="$VENV_DIR/bin/python"
if [ ! -x "$TARGET_PY" ]; then
  echo "ERROR: Expected venv python at $TARGET_PY" >&2
  exit 1
fi

if "$TARGET_PY" -m pip --version >/dev/null 2>&1; then
  PIP_CMD=("$TARGET_PY" -m pip)
else
  PIP_BOOTSTRAP_PYTHON="${PIP_BOOTSTRAP_PYTHON:-/root/.local/share/graphify-venv/bin/python}"
  if [ ! -x "$PIP_BOOTSTRAP_PYTHON" ]; then
    echo "ERROR: venv has no pip and PIP_BOOTSTRAP_PYTHON ($PIP_BOOTSTRAP_PYTHON) not found." >&2
    exit 1
  fi
  PIP_CMD=("$PIP_BOOTSTRAP_PYTHON" -m pip --python "$TARGET_PY")
fi

TMP_WHEEL_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_WHEEL_DIR"' EXIT

echo "Downloading gflow-cli==$GFLOW_VERSION wheel for SHA-256 verification..."
"${PIP_CMD[@]}" download --no-cache-dir --no-deps --only-binary=:all: "gflow-cli==$GFLOW_VERSION" -d "$TMP_WHEEL_DIR"

ACTUAL_SHA256="$(sha256sum "$TMP_WHEEL_DIR/$WHEEL_NAME" | awk '{print $1}')"
if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
  echo "ERROR: SHA-256 mismatch for $WHEEL_NAME!" >&2
  echo "  expected: $EXPECTED_SHA256" >&2
  echo "  actual:   $ACTUAL_SHA256" >&2
  exit 1
fi
echo "Verified $WHEEL_NAME SHA-256: $ACTUAL_SHA256"

echo "Installing verified gflow-cli==$GFLOW_VERSION into isolated $VENV_DIR..."
"${PIP_CMD[@]}" install --no-cache-dir "$TMP_WHEEL_DIR/$WHEEL_NAME"

"$VENV_DIR/bin/gflow" --version
