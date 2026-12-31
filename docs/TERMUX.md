# Deployment Guide: Termux (Android ARM64)

Panduan ini menjelaskan cara menjalankan **NOVA WhatsApp Bot** di Android menggunakan **Termux** + **PM2** tanpa mengganggu konfigurasi Windows (`ecosystem.config.cjs`).

> **PERINGATAN KRITIS — Jangan Jalankan Sesi Baileys Ganda!**
> Satu akun/sesi WhatsApp (`data/baileys-auth.db`) **tidak boleh** dijalankan bersamaan di PC dan Termux. Matikan instance PC terlebih dahulu (`pm2 stop nova-whatsapp`) sebelum menyalakan instance di Termux agar tidak terjadi konflik `440 connectionReplaced` atau kerusakan sesi.

---

## 1. Prasyarat

- Install **Termux** dan **Termux:Boot** dari **F-Droid** (jangan dari Google Play yang sudah usang).
- Pastikan Node.js LTS (`>= 22.5` untuk `node:sqlite`) tersedia di Termux.
- Catatan kompatibilitas Android ARM64 (Bionic libc):
  - `ffmpeg` dan `yt-dlp`: disarankan pakai binary native Termux (`pkg install ffmpeg`, `pip install yt-dlp`), lalu set `FFMPEG_PATH`/`FFPROBE_PATH` di `.env` jika diperlukan.
  - `sharp`: di beberapa perangkat Android ARM64 mungkin membutuhkan `pkg install -y build-essential binutils python libvips` jika prebuilt binary tidak cocok.
  - `onnxruntime-node` (`!removebg`) dan `playwright` Chromium (`!ss`) menargetkan glibc Linux, bukan Android Bionic, sehingga kedua fitur berat tersebut umumnya tidak didukung langsung di Termux tanpa `proot-distro`.

---

## 2. Clone Repository Private & Setup

1. Buka Termux, update paket dasar, dan siapkan akses GitHub:
   ```sh
   pkg update && pkg upgrade -y
   pkg install -y git gh
   gh auth login
   ```
   *(Atau gunakan Personal Access Token / PAT classic/fine-grained saat `git clone https://github.com/<user>/nova-whatsapp.git`.)*

2. Clone repository:
   ```sh
   cd "$HOME"
   git clone https://github.com/<user>/nova-whatsapp.git
   cd "$HOME/nova-whatsapp"
   ```

3. Jalankan script setup:
   ```sh
   sh scripts/termux/setup.sh
   ```

4. Isi `.env` secara **aman** (JANGAN lewat GitHub!):
   - Transfer `.env` dari PC secara privat (mis. via LocalSend / ADB / SSH `scp` / copy manual ke `nano .env`).
   - Pastikan `OWNER_NUMBERS` / `OWNER_LIDS` dan API key yang dipakai sudah benar.
   - Bila memakai `ffmpeg` native Termux:
     ```env
     FFMPEG_PATH=/data/data/com.termux/files/usr/bin/ffmpeg
     FFPROBE_PATH=/data/data/com.termux/files/usr/bin/ffprobe
     ```

---

## 3. Menjalankan, Menghentikan & Memantau Log

- **Start / Reload (mengaktifkan `termux-wake-lock` + `pm2 save`):**
  ```sh
  sh scripts/termux/start.sh
  ```
- **Lihat status & log:**
  ```sh
  pm2 status nova-whatsapp
  pm2 logs nova-whatsapp --lines 40
  ```
- **Stop (melepas `termux-wake-lock`):**
  ```sh
  sh scripts/termux/stop.sh
  ```
- **Update aman dari GitHub:**
  ```sh
  sh scripts/termux/update.sh
  ```
  Tambahkan `--install` jika ingin memaksa `npm ci` walau `package-lock.json` tidak berubah.

---

## 4. Auto-Start Saat HP Reboot (`Termux:Boot`)

1. Buka aplikasi **Termux:Boot** minimal satu kali agar Android mendaftarkannya.
2. Salin template boot script:
   ```sh
   mkdir -p "$HOME/.termux/boot"
   cp "$HOME/nova-whatsapp/scripts/termux/boot.sh" "$HOME/.termux/boot/start-nova.sh"
   chmod +x "$HOME/.termux/boot/start-nova.sh"
   ```
   *(Jika repo tidak berada di `$HOME/nova-whatsapp`, tambahkan `export NOVA_REPO_DIR="/path/ke/repo"` sebelum baris `REPO_DIR=` di `start-nova.sh`.)*
3. Log proses boot otomatis tersimpan di `~/nova-whatsapp/logs/termux-boot.log`.

---

## 5. Checklist Anti-Kill Android

- [ ] **Battery Optimization:** Set **Termux** dan **Termux:Boot** ke **Unrestricted / Tidak dibatasi**.
- [ ] **Phantom Process Killer (Android 12+):** Matikan *"Disable child process restrictions"* di Developer Options, atau jalankan lewat ADB dari PC:
  ```sh
  adb shell "/system/bin/device_config set_sync_disabled_for_tests persistent"
  adb shell "/system/bin/device_config put activity_manager max_phantom_processes 2147483647"
  ```
- [ ] **ROM Vendor (Xiaomi HyperOS / MIUI, Oppo ColorOS, Vivo, Samsung):**
  - Aktifkan **Autostart / Mulai otomatis** untuk Termux dan Termux:Boot.
  - **Lock / Kunci** aplikasi Termux di layar *Recents*.
  - Matikan fitur penghemat baterai agresif / *pause app activity if unused*.
- [ ] **Wake-lock:** Pastikan notifikasi Termux menampilkan *wake lock held* saat bot aktif.
