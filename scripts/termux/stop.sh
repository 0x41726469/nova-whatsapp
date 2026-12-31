#!/data/data/com.termux/files/usr/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_DIR"

run_pm2() {
  if [ -n "${PREFIX:-}" ] && [ -f "$PREFIX/bin/pm2" ]; then
    node "$PREFIX/bin/pm2" "$@"
  else
    pm2 "$@"
  fi
}

run_pm2 stop ecosystem.termux.config.cjs || run_pm2 stop nova-whatsapp || true

if command -v termux-wake-unlock >/dev/null 2>&1; then
  termux-wake-unlock || echo "WARNING: Failed to release termux-wake-unlock." >&2
  echo "[OK] Released termux-wake-lock (saves battery when bot is stopped)."
fi

echo "Tip: If you don't want wake-lock held by other sessions, verify Termux notification status."
