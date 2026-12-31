#!/data/data/com.termux/files/usr/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_DIR"

FORCE_INSTALL=0
for arg in "$@"; do
  case "$arg" in
    --install)
      FORCE_INSTALL=1
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: sh scripts/termux/update.sh [--install]" >&2
      exit 1
      ;;
  esac
done

if [ -n "$(git status --porcelain)" ]; then
  echo "WARNING: Working tree has uncommitted changes:" >&2
  git status -s >&2
  echo "Commit, stash, or revert them before running update.sh." >&2
  exit 1
fi

OLD_LOCK_HASH=""
if [ -f package-lock.json ]; then
  OLD_LOCK_HASH="$(cksum package-lock.json)"
fi

echo "[GIT] Pulling latest changes (--ff-only)..."
git pull --ff-only

NEW_LOCK_HASH=""
if [ -f package-lock.json ]; then
  NEW_LOCK_HASH="$(cksum package-lock.json)"
fi

if [ "$FORCE_INSTALL" -eq 1 ] || [ "$OLD_LOCK_HASH" != "$NEW_LOCK_HASH" ]; then
  echo "[NPM] Installing dependencies..."
  npm ci
else
  echo "[NPM] package-lock.json unchanged — skipping npm ci (pass --install to force)."
fi

echo "[BUILD] Building TypeScript..."
npm run build

echo "[PM2] Reloading via start.sh..."
sh "$SCRIPT_DIR/start.sh"
