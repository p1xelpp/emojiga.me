#!/bin/sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

if [ "$(uname -s)" != "Darwin" ]; then
    echo "Build the macOS version on a Mac; cross-compiling from this system is not supported." >&2
    exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
    echo "Python 3 is required to build the macOS version." >&2
    exit 1
fi

exec python3 "$ROOT_DIR/build_bin.py"