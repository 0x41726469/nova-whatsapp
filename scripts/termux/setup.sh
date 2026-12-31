#!/data/data/com.termux/files/usr/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_DIR"

echo "=== NOVA WhatsApp — Termux Setup ==="

if [ -z "${PREFIX:-}" ]; then
  echo "WARNING: PREFIX is not set. This script is designed for Termux on Android." >&2
fi

if ! command -v pkg >/dev/null 2>&1; then
  echo "ERROR: 'pkg' not found. Please run this inside Termux." >&2
  exit 1
fi

install_pkg_if_missing() {
  cmd_name="$1"
  pkg_name="$2"
  if command -v "$cmd_name" >/dev/null 2>&1; then
    echo "[OK] $cmd_name already installed: $(command -v "$cmd_name")"
  else
    echo "[INSTALL] Installing $pkg_name..."
    pkg install -y "$pkg_name"
  fi
}

install_pkg_if_missing node nodejs-lts
install_pkg_if_missing git git
install_pkg_if_missing ffmpeg ffmpeg
install_pkg_if_missing python python

if command -v pm2 >/dev/null 2>&1; then
  echo "[OK] pm2 already installed: $(command -v pm2)"
else
  echo "[INSTALL] Installing pm2 globally via npm..."
  npm install -g pm2
fi

if command -v yt-dlp >/dev/null 2>&1; then
  echo "[OK] yt-dlp already installed: $(command -v yt-dlp)"
else
  echo "[INSTALL] Installing yt-dlp via pip..."
  python -m pip install -U yt-dlp || echo "WARNING: yt-dlp installation failed (downloader commands may be unavailable)." >&2
fi

mkdir -p "$REPO_DIR/logs" "$REPO_DIR/data"

if [ ! -f "$REPO_DIR/.env" ]; then
  if [ -f "$REPO_DIR/.env.example" ]; then
    cp "$REPO_DIR/.env.example" "$REPO_DIR/.env"
    echo "[CREATED] Copied .env.example -> .env (please edit .env before starting)."
  else
    echo "WARNING: .env and .env.example not found." >&2
  fi
else
  echo "[OK] Existing .env found — leaving it untouched."
fi

echo "[NPM] Installing dependencies..."
if ! npm ci; then
  echo "WARNING: 'npm ci' failed." >&2
  echo "If a native addon (e.g. node-gyp / sharp) failed to compile on Android ARM64, try:" >&2
  echo "  pkg install -y build-essential binutils python libvips" >&2
  echo "Then re-run: npm ci (or npm install if package-lock.json needs updating)." >&2
  exit 1
fi

echo "[BUILD] Building TypeScript..."
npm run build

if command -v termux-fix-shebang >/dev/null 2>&1 && [ -n "${PREFIX:-}" ] && [ -f "$PREFIX/bin/pm2" ]; then
  termux-fix-shebang "$PREFIX/bin/pm2" || true
  echo "[OK] Applied termux-fix-shebang to $PREFIX/bin/pm2"
fi

echo ""
echo "=== Setup Complete ==="
echo "Next steps:"
echo "1. IMPORTANT: Stop any NOVA instance running on your PC first (avoid Baileys 440 session conflict)."
echo "2. Edit .env with your keys and settings (tip: set FFMPEG_PATH/FFPROBE_PATH if using Termux ffmpeg)."
echo "3. Run: sh scripts/termux/start.sh"
