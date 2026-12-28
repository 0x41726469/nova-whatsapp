# NOVA WhatsApp Bot — 24/7 Production Deployment Guide

## 1. Prerequisites & Security Baseline

- **Node.js Version:** Upgrade to **Node.js >= 26.15.1** (addresses `CVE-2026-143945`). Check with `node -v`.
- **Single-Instance Rule (CRITICAL):** Baileys WhatsApp Signal sessions **must only run in a single process** (`instances: 1`, `exec_mode: 'fork'`).
  - **NEVER** run `npm start` or `npm run dev` while PM2 is running `nova-whatsapp`.
  - NOVA enforces this via `./.nova.lock` (`INSTANCE_LOCK_FILE`). Starting a second instance while the first PID is alive will fail fast to prevent WhatsApp `440` session conflicts and Bad MAC errors.
- **Database Migrations:** Ensure all migrations in `supabase/migrations/` (`0001` through `0006_phase9b_recovery.sql`) have been applied in your Supabase SQL Editor if `SUPABASE_ENABLED=true`.

---

## 2. Build & Start with PM2

1. Install PM2 globally (if not already installed):
   ```bash
   npm install -g pm2
   ```
2. Build the TypeScript project:
   ```bash
   npm run build
   ```
3. Start NOVA under PM2 using `ecosystem.config.cjs`:
   ```bash
   npm run pm2:start
   ```
4. Verify status & logs:
   ```bash
   npm run pm2:status
   npm run pm2:logs
   ```
5. Save the PM2 process list so it can be restored across reboots:
   ```bash
   pm2 save
   ```

> **Note:** `ecosystem.config.cjs` uses `.cjs` because `package.json` sets `"type": "module"`. Never switch `exec_mode` to `cluster` or increase `instances` above `1`.

---

## 3. Auto-Start on Reboot

### Windows (Local / Windows Server)
PM2 does **not** support `pm2 startup` natively on Windows.
- **Recommended:** Use **`pm2-installer`** to register PM2 as a native Windows Service so NOVA starts automatically even before a user logs in (prefer `pm2-installer` over legacy `pm2-windows-startup`).
- After installing the service, run `npm run pm2:start` and `pm2 save`.

### Linux VPS (Ubuntu / Debian)
1. Generate and apply the systemd startup unit:
   ```bash
   pm2 startup
   ```
   Run the exact `sudo env PATH=...` command printed by PM2.
2. Save the running process list:
   ```bash
   pm2 save
   ```

---

## 4. Log Rotation

Configure `pm2-logrotate` so `./logs/pm2-out.log` and `./logs/pm2-err.log` do not fill the disk:

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 20M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress true
```

---

## 5. Encrypted Session Backup & Restore

1. Set a strong passphrase (`>= 16` chars) in `.env`:
   ```env
   SESSION_BACKUP_KEY=your-strong-passphrase-at-least-16-chars
   ```
2. From WhatsApp (owner-only), run:
   ```text
   !backup session
   ```
   (Add `--send` in a **private** owner chat if you want the `.nova.enc` file delivered as a WhatsApp document.)
3. To restore a session backup on a server:
   - **Stop the bot first** (`npm run pm2:stop`) so no live process holds `baileys-auth.db` or `.nova.lock`.
   - Run the CLI restore script:
     ```bash
     npx tsx scripts/restore-session.ts ./backups/session-backup-<timestamp>.nova.enc --confirm
     ```
   - Start the bot again (`npm run pm2:start`).

---

## 6. Post-Deploy Checklist

- [ ] `node -v` is `>= 26.15.1` (or latest patched LTS).
- [ ] `.env` has `NODE_ENV=production`, `OWNER_NUMBERS` / `OWNER_LIDS`, `SESSION_BACKUP_KEY` (`>= 16` chars), and `ERROR_ALERT_ENABLED=true`.
- [ ] `npm run pm2:status` shows `nova-whatsapp` as `online` with `mode: fork` and `1` instance.
- [ ] `!status` and `!runtime` respond in WhatsApp.
- [ ] `!health` confirms Supabase, AI providers, `ffmpeg`, `yt-dlp`, and backup key readiness.
- [ ] `!restart` cleanly restarts the bot via PM2 and sends `"NOVA sudah kembali online (uptime 0s)"`.
- [ ] `pm2 save` executed and `pm2-logrotate` installed.
