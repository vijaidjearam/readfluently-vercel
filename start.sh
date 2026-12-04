#!/usr/bin/env bash
set -u

export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd -- "$SCRIPT_DIR" || exit 1

pause_if_tty() {
    if [[ -t 0 ]]; then
        read -r -p 'Press Enter to continue . . .' _ || true
    fi
}

printf '\n'
printf ' =====================================================\n'
printf '  ReadFluently -- Vosk streaming speech server\n'
printf '  Low-latency EN/FR reading trainer (offline, CPU)\n'
printf ' =====================================================\n\n'

if command -v python3 >/dev/null 2>&1; then
    PY=python3
elif command -v python >/dev/null 2>&1; then
    PY=python
else
    printf '[ERROR] Python was not found in PATH\n' >&2
    printf 'Install Python 3.9-3.12 from https://www.python.org/downloads/\n' >&2
    pause_if_tty
    exit 1
fi

"$PY" --version

printf '\n[INFO] Installing dependencies...\n'
if ! "$PY" -m pip install --disable-pip-version-check -r requirements.txt; then
    printf '[ERROR] Dependency installation failed. See the pip error above.\n' >&2
    pause_if_tty
    exit 1
fi

mkdir -p models || {
    printf '[ERROR] Could not create the models directory.\n' >&2
    pause_if_tty
    exit 1
}

get_model() {
    local name="$1"
    local archive="models/${name}.zip"

    if [[ -e "models/${name}/am" ]]; then
        printf '[OK] Model %s already present.\n' "$name"
        return 0
    fi

    printf '[INFO] Downloading %s ...\n' "$name"
    if command -v curl >/dev/null 2>&1; then
        if ! curl -L --fail --retry 3 -o "$archive" "https://alphacephei.com/vosk/models/${name}.zip"; then
            rm -f -- "$archive"
            return 1
        fi
    elif command -v wget >/dev/null 2>&1; then
        if ! wget --tries=4 -O "$archive" "https://alphacephei.com/vosk/models/${name}.zip"; then
            rm -f -- "$archive"
            return 1
        fi
    else
        printf '[ERROR] Neither curl nor wget is available for model downloads.\n' >&2
        rm -f -- "$archive"
        return 1
    fi

    printf '[INFO] Extracting %s ...\n' "$name"
    if command -v unzip >/dev/null 2>&1; then
        if ! unzip -q -o "$archive" -d models; then
            if ! "$PY" -m zipfile -e "$archive" models; then
                rm -f -- "$archive"
                return 1
            fi
        fi
    elif ! "$PY" -m zipfile -e "$archive" models; then
        rm -f -- "$archive"
        return 1
    fi

    rm -f -- "$archive"
    return 0
}

if ! get_model vosk-model-small-en-us-0.15 || ! get_model vosk-model-small-fr-0.22; then
    printf '\n[ERROR] Model download failed. Check your internet connection and retry.\n' >&2
    printf '        You can also download manually from https://alphacephei.com/vosk/models\n' >&2
    printf '        and unzip into the "models" folder.\n' >&2
    pause_if_tty
    exit 1
fi

printf '\n[INFO] Starting ReadFluently server...\n'
printf '       Browser URL: http://localhost:8080\n'
printf '       Press Ctrl+C here to stop the server.\n\n'
"$PY" -u server.py
server_exit=$?
if [[ "$server_exit" -ne 0 ]]; then
    printf '[ERROR] Server exited with code %s. Review the output above.\n' "$server_exit" >&2
else
    printf '[INFO] Server stopped.\n'
fi
pause_if_tty
exit "$server_exit"
