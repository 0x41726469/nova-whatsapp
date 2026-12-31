#!/data/data/com.termux/files/usr/bin/sh
set -eu

# Template for ~/.termux/boot/start-nova.sh
# Copy this file there and make it executable:
#   mkdir -p "$HOME/.termux/boot"
#   cp "$HOME/nova-whatsapp/scripts/termux/boot.sh" "$HOME/.termux/boot/start-nova.sh"
#   chmod +x "$HOME/.termux/boot/start-nova.sh"

export PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
export HOME="${HOME:-/data/data/com.termux/files/home}"
export PATH="$PREFIX/bin:$PREFIX/bin/applets:$PATH"

if [ -f "$PREFIX/etc/profile" ]; then
  # shellcheck disable=SC1091
  . "$PREFIX/etc/profile"
fi

REPO_DIR="${NOVA_REPO_DIR:-$HOME/nova-whatsapp}"
LOG_DIR="$REPO_DIR/logs"
BOOT_LOG="$LOG_DIR/termux-boot.log"

mkdir -p "$LOG_DIR"
log_msg() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S %z')" "$1" >> "$BOOT_LOG"
}

log_msg "Boot script started (REPO_DIR=$REPO_DIR)."

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock && log_msg "Acquired termux-wake-lock." || log_msg "Failed to acquire termux-wake-lock."
fi

# Wait briefly for Wi-Fi/mobile data and DNS to come up after reboot
sleep 10
ATTEMPT=1
MAX_ATTEMPTS=12
while [ "$ATTEMPT" -le "$MAX_ATTEMPTS" ]; do
  if node -e "require('node:dns').lookup('web.whatsapp.com', (e) => process.exit(e ? 1 : 0))" >/dev/null 2>&1; then
    log_msg "Network/DNS ready on attempt $ATTEMPT."
    break
  fi
  log_msg "Waiting for network/DNS ($ATTEMPT/$MAX_ATTEMPTS)..."
  ATTEMPT=$((ATTEMPT + 1))
  sleep 5
done

if [ ! -d "$REPO_DIR" ]; then
  log_msg "ERROR: Repo directory not found: $REPO_DIR"
  exit 1
fi

cd "$REPO_DIR"

if [ -f "$PREFIX/bin/pm2" ]; then
  node "$PREFIX/bin/pm2" resurrect >> "$BOOT_LOG" 2>&1 && log_msg "PM2 resurrect succeeded." || {
    log_msg "PM2 resurrect failed; falling back to scripts/termux/start.sh."
    sh "$REPO_DIR/scripts/termux/start.sh" >> "$BOOT_LOG" 2>&1 || log_msg "Fallback start.sh failed."
  }
elif command -v pm2 >/dev/null 2>&1; then
  pm2 resurrect >> "$BOOT_LOG" 2>&1 && log_msg "PM2 resurrect succeeded." || {
    log_msg "PM2 resurrect failed; falling back to scripts/termux/start.sh."
    sh "$REPO_DIR/scripts/termux/start.sh" >> "$BOOT_LOG" 2>&1 || log_msg "Fallback start.sh failed."
  }
else
  log_msg "ERROR: pm2 not found."
  exit 1
fi

log_msg "Boot script finished."
