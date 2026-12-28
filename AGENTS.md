# NOVA WhatsApp Bot — Project Rules & Architecture Guide

You are acting as Software Architect, Senior Backend Engineer, and Technical Reviewer for **NOVA**, a personal/private multifunctional WhatsApp bot.

**Core Principle:** Build the core once, extend through plugins, and keep every service replaceable.

---

## 1. Tech Stack & Package Rules

- **Runtime:** Node.js LTS (check local `node -v`) + TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, ESM with `"type": "module"`).
- **WhatsApp Gateway:** Official `baileys` npm package **ONLY** (version `>= 7.2.2`, latest `7.3.0`).
  - **CRITICAL:** Never install third-party/unofficial Baileys forks (high malware/supply-chain risk).
  - Do NOT install both `baileys` and `@whiskeysockets/baileys`.
  - Check actual APIs and types against `node_modules/baileys` `.d.ts` files and `https://baileys.wiki/llms.txt` before coding—do not rely on outdated Baileys v6 snippets.
  - `printQRInTerminal` is deprecated; listen to `qr` in `connection.update` and render via `qrcode-terminal`.
  - Prefer `useSqliteAuthState` (local SQLite session using Node's `node:sqlite`) over `useMultiFileAuthState`. Do NOT store Baileys Signal keys in Supabase for a single-instance bot.
  - Handle LID (`@lid`) alongside PN (`@s.whatsapp.net`): check `key.remoteJidAlt` / `key.participantAlt` and `sock.signalRepository.lidMapping.getPNForLID()`. Use `isPnUser` (not deprecated `isJidUser`).
- **Database (Phase 3+):** Supabase (PostgreSQL, Storage, Realtime if needed, migrations, server-side SDK). Service role key stays backend-only.
- **AI Integration (Phase 4+):** Modular multi-provider AI router/adapters (`OpenAI`-compatible & `Google Gemini` native) behind a swappable `AIProvider` / `AIRouter` contract (`AIRequest` / `AIResponse`).
  - Provider keys are configured via `.env` (never logged); an external AI API aggregator can still be plugged in later via the same `AIProvider` interface.
- **Optional Infrastructure (later phases):** Redis, BullMQ, Docker, Docker Compose.
- **Python Rule:** Only introduce Python if needed later for dedicated image/speech/compute microservices. Do NOT build a new Python AI backend.

---

## 2. Architecture & Directory Strategy

Start with a clean **single-package modular layout** in Phase 1 (avoid premature monorepo/workspace overhead until a second service or dashboard actually exists), while keeping strict module boundaries so packages can be extracted later:

```text
src/
├── adapters/
│   ├── whatsapp/        # Baileys gateway & auth-store ONLY (isolated from core/plugins)
│   ├── supabase/        # Phase 3+
│   └── ai-aggregator/   # Phase 4+
├── core/                # Neutral types, message handler, command parser, owner auth, plugin loader
├── commands/            # Built-in core commands (e.g., !ping, !status)
├── plugins/             # Phase 2+ modular feature plugins (ai, downloader, sticker, search, utilities, productivity, entertainment, network-toolkit, automation)
├── middleware/          # Phase 2+ (rate limit, cooldown, permission, token/quota check)
├── config/              # Zod-validated env config (fail-fast)
├── utils/               # Pino structured logger, helpers
└── index.ts             # Bootstrapper & graceful shutdown
```

**Architectural Invariants:**
1. Plugins and core logic MUST NEVER import from `baileys` directly. Always communicate through neutral interfaces (`NormalizedMessage`, `MessagingGateway`, `CommandContext`).
2. One plugin crashing or throwing must NEVER crash the entire bot (error isolation).
3. Avoid monolithic single-file architecture. Separate config, adapters, core routing, services, repositories, and handlers.
4. No `any` without a concrete, documented reason.
5. Do NOT add dependencies without a clear technical justification.
6. Never expose secrets, tokens, or credentials in logs or code.

---

## 3. Feature Catalog Scope (Reference Only — Do NOT Build All at Once)

- **A. AI & Smart Assistant:** Chat, multi-model, vision, document/PDF analysis, translation, rewriter, coding assistant, web search, persona, memory, voice (STT/TTS), image gen, OCR, multi-agent, model comparison, second opinion, custom prompt, export, agent mode (explicit approval for sensitive actions), personal KB.
  - Phase 13A policy (`ai` plugin): `!ai`/`!ask`, `!model`, `!reset`, `!persona`/`!role`, `!aimem` (DM-only `privateOnly: true`, max 50/user), `!aiprompt`, `!translate`/`!tr`, `!rewrite`/`!paraphrase`/`!grammar`, `!summarize`/`!tldr`, `!aiexport` (DM-only). Uses `AIRouter` with sliding window trimming, hourly `AIQuotaTracker`, model allowlist validation, `<untrusted_content>` delimiter for quoted/user text, and `redactSecrets()` on errors.
  - Phase 13B policy (`ai-multimodal` plugin, 19/23 Bagian A): `!vision`, `!ocr`, `!docai`, `!pdfsum`, `!stt`/`!transcribe`, `!tts`, `!imagine` (default OFF `AI_IMAGE_ENABLED=false`). Enforces magic-byte validation (`JPEG`/`PNG`/`WebP`, `%PDF-`, `OGG`/`MP3`/`WAV`/`M4A`/`FLAC`), strict size/duration caps, `AI_MEDIA_HOURLY_LIMIT`, `ssrfSafePinnedFetch` for generated image URLs, `<untrusted_content>` wrapping for extracted text/transcripts, temp dir cleanup in `finally`, and `redactSecrets()` on errors.
  - Phase 13C policy (`ai-advanced` plugin, completes 23/23 Bagian A): `!code` (pure LLM, zero `eval`/exec, `<untrusted_content>`), `!debate`/`!discuss` (max 2 rounds + moderator synthesis, 60s timeout), `!compare` (2-3 allowlisted models via `Promise.allSettled`, honest `< 2` warning), `!opinion`/`!second` (alternate provider if available, honest 1-model fallback). Enforces `AI_MULTI_HOURLY_LIMIT`, never injects private `ai_user_memories` in groups, and redacts secrets on errors.
- **B. Downloader & Multimedia:** TikTok/IG/YT/Pinterest/FB media tools, Spotify metadata, sticker maker/pack/to-image, image/video/audio converters & compressor, bg remover, upscaler, GIF maker, website screenshot, thumbnail gen, audio extraction, metadata inspector. (No auth/paywall bypassing; respect ToS.)
  - Note on `heavy-media` plugin (Phase 7C): `@imgly/background-removal-node` is licensed under **AGPL-3.0**, and `!ss` (Playwright) must use SSRF-safe pinned fetch via `context.route()` without `route.continue()`.
- **C. Productivity:** Reminders (one-off/recurring/smart), to-do, notes, daily briefing, calendar, countdown, Pomodoro, habit/expense tracker, journal, bookmarks, clipboard, password gen, file manager, voice notes, chat-to-task, link intelligence.
  - Phase 11A policy (`productivity` plugin): `!rremind`, `!rlist`, `!rpause`, `!rresume`, `!rdel`, `!todo`, `!note`/`!notes`/`!qnote` (DM-only), `!countdown`/`!cd`, `!pomo`/`!pomodoro`, `!briefing` (DM-only, default OFF), `!bookmark`/`!bm`. All records are strictly scoped by `user_id` (anti-IDOR) and all date/recurrence calculations use `Asia/Jakarta` (WIB).
  - Phase 11B policy (`personal-vault` plugin): `!habit`, `!expense`/`!spend`, `!income`, `!budget` (IDR `BIGINT`), `!journal`, `!clip`, `!passgen`/`!passphrase` (CSPRNG `crypto.randomInt`, zero DB/log), `!file`/`!files` (local sandbox `./data/user-files/<userId>/<uuid>`, 10 MB/file, 25 files / 50 MB per user). Financial, journal, clipboard, password, and file commands are strictly DM-only, and CSV exports neutralize formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`).
  - Phase 11C policy (`smart-productivity` plugin): `!cal` (`.ics` RFC 5545 export/import, DM-only), `!sremind` (natural language WIB parser + AI fallback), `!vnote` (DM-only, sandbox audio + optional Groq STT), `!c2t`/`!extract` (chat-to-task with `--save`), `!link` (`ssrfSafePinnedFetch` + HTML metadata + `--ai`/`--save`), `!kb` (DM-only cross-source search & RAG Q&A scoped by `user_id` with `<untrusted_content>`).
- **D. Search & Info:** Web search, AI research, news, weather, currency, timezone, Wikipedia, maps, IP/DNS/WHOIS/SSL lookup, website status, URL reputation.
  - Phase 8B (`search-info` plugin): `!kurs`, `!tz`, `!wiki`, `!maps` (Open-Meteo CC BY 4.0), `!search` (`SEARCH_PROVIDER=tavily|searxng`, `TAVILY_API_KEY`, `SEARXNG_BASE_URL`), `!news` (Google News RSS, `processEntities: false`, 15m cache), `!research` (untrusted snippet wrapper `<untrusted_web_results>`), and `!scanurl` (heuristics + `ssrfSafePinnedFetch` + optional `URLHAUS_AUTH_KEY` / `VT_API_KEY`).
- **E. Network Toolkit:** Ping, DNS resolve, traceroute, HTTP headers, port check, ASN/IP info, latency/uptime monitor. (Authorized targets only; no aggressive scanning.)
  - Phase 8A policy: `nettools` active diagnostics (`!ping`, `!trace`, `!port`, `!ssl`, `!http`, `!monitor`) enforce SSRF guard (unless `NETTOOLS_ALLOW_PRIVATE=true`), `execFile` with `shell: false`, strict target validation (no leading `-`), and `!port` is capped at 5 ports per command (no range scans).
- **F. Automation & Workflow:** Scheduled messages, auto-reply, keyword triggers, RSS/website/price/uptime monitors, email/calendar integrations, workflow chains (trigger, condition, action, history, error handling).
  - Phase 12A policy (`automation` plugin): `!schedule` (cross-chat / arbitrary JIDs strictly `ownerOnly`, regular users restricted to current chat / DM), `!autoreply` (default OFF opt-in, WIB `active_hours_wib` with overnight support, group admin/owner only, `--global` ownerOnly), `!trigger` (`reply`/`react`/`alias` depth-1 through `MessageHandler` obeying normal `ownerOnly` & middleware checks, anti-ReDoS literal matching `exact|contains|startswith|word`), and `!afk`. `AutomationEngine` skips `fromMe`, `status@broadcast`, and prefixed commands, with per-rule cooldown (>= 30s) and hourly chat cap.
  - Phase 12B policy (`automation-monitors` plugin): `!rss` (>= 15m), `!webmon` (>= 15m), and `!pricemon` (>= 30m) all use `ssrfSafePinnedFetch`, max 10 active monitors per type per user, baseline-on-add (no spam), and `XMLParser` with `processEntities: false` + `<!DOCTYPE`/`<!ENTITY` rejection. `!email` is default OFF (`EMAIL_ENABLED=false`), strictly `ownerOnly: true` + `privateOnly: true` (DM-only), uses `.env`-only TLS hosts (`rejectUnauthorized: true`) or `RESEND_API_KEY`, strips CRLF headers, and wraps AI summaries in `<untrusted_email_content>`.
  - Phase 12C policy (`workflows-agent` plugin, completes 14/14 Bagian F): `!workflow` (allowlist steps only, max 5 steps, 30s timeout, zero `eval`/shell, blocks recursive/admin commands `!workflow`/`!trigger`/`!autoreply`/`!agent`/`!restart`/`!email`/`!backup`), `!smartauto` (opt-in paused by default, hooked to `price_below`/`web_changed`/`rss_new`/`uptime_down`), `!agent` (strictly `ownerOnly: true`, max 5 ReAct steps, 45s timeout, read-only tool allowlist with `<untrusted_tool_output>`), and `!wfbuild` (preview-first `draft`, requires `!workflow confirm <id>`). All `workflow_runs`, `agent_runs`, and `ErrorNotifier` payloads pass through `redactSecrets()`.
- **G. Entertainment & Economy:** RPG, Trivia, Wordle, Tic-Tac-Toe, RPS, Truth or Dare, quotes, facts, horoscope, music discovery, lyrics, leaderboard, XP, inventory, achievements, daily rewards, and optional token/credit ledger for fair rate-limiting of AI & games.
  - Phase 14A policy (`entertainment` plugin, 10/16 Bagian G): `!quote`, `!fact`, `!horoscope`/`!zodiac`, `!tod`/`!truth`/`!dare`, `!rps`/`!suit` (CSPRNG `crypto.randomInt`, bounded bet `10..1000`, atomic wallet deduction), `!trivia` & `!wordle` (chat-scoped `BoundedCache` sessions with TTL auto-expiry, zero `chat_id` cross-leak, fail-soft local decks when external quote/fact APIs fail; daily token reward caps `TRIVIA_DAILY_TOKEN_CAP=100`, `WORDLE_DAILY_TOKEN_CAP=160`).
  - Phase 14B policy (`progression-rpg` plugin, completes 16/16 Bagian G & 147/147 total NOVA features): `!ttt` (chat-scoped `BoundedCache` 5m TTL, PvP & Minimax Bot with `randomInt`), `!music` (iTunes + Deezer fallback, 8s timeout), `!lyrics` (LRCLIB + `lyrics.ovh` fallback, safe truncation), `!xp`/`!level`/`!rank` & `!xptop` (45s passive XP cooldown, `level = floor(sqrt(xp / 100)) + 1`), `!inventory`/`!inv`, `!achievements`/`!ach`, and `!rpg` (`warrior`/`mage`/`rogue`, stamina regen, hunt/heal/shop/buy/use/sell with `ITEM_CATALOG` allowlist, single-flight per-user locks, `randomInt` RNG, and `.eq('user_id', userId)` anti-IDOR isolation).
- **H. WhatsApp Interaction:** Quick replies, list selection, reply-to-message, media handling, polls, group events, reactions, group info, presence/typing indicators (within protocol support).
  - Phase 10A policy (`interaction` plugin): `!react`, `!poll`, `!pollresult`/`!polls`, `!pollclose`, `!presence` (`ownerOnly` for JID/global), `!statusmon` (`ownerOnly`, DM-only list). `status@broadcast` and group statuses (`isGroupStatus`) are recorded to an in-memory ring buffer (`STATUS_BUFFER_SIZE=50`, `STATUS_AUTO_READ=false` default) and NEVER routed to command execution. Poll votes normalize LID/PN JIDs via `jidNormalizedUser`.
  - Phase 10B policy (`group-interaction` plugin): `!groupinfo`/`!ginfo`, `!groupadmins`/`!admins`, `!groupinvite` (group admin/owner only), `!groupevents` (default OFF per group, admin/owner only), `!event` (WIB native event + text fallback), `!quick` (`replyButtons` / `list` with automatic numbered text fallback). Interactive responses are sanitized before entering `MessageHandler` and obey normal cooldown/permission checks. `PollRepository` restores `poll_enc_key_b64` to `messageContextInfo.messageSecret` in `getMessage` / poll updates.
- **I. System & Owner Control:** Dashboard status, ping, runtime, plugin list/toggle, logs, backup, restart, AI usage stats, model selector, privacy settings, error alerts, auto-recovery, API health, queue/storage monitoring, encrypted session backup.
  - Phase 9A policy: `!runtime`, `!logs`, `!stats`, `!health`, `!queue`, `!storage`, and `!backup` are strictly `ownerOnly: true`; `!privacy` is user-scoped (anti-IDOR). Secret values are redacted before entering the log ring buffer, `!backup session` uses AES-256-GCM + `scryptSync` (fail-closed if `SESSION_BACKUP_KEY` < 16 chars), and `--send` is blocked in group chats.
  - Phase 9B policy: Single-instance PID lock (`./.nova.lock`) prevents running multiple Baileys processes; PM2 uses `ecosystem.config.cjs` (`instances: 1`, `exec_mode: 'fork'`). `ErrorNotifier` redacts secrets and rate-limits alerts; `!restart` is `ownerOnly: true` and exits cleanly (`0`) after graceful shutdown without shell commands.

---

## 4. Planned Supabase Schema (Phase 3 Reference)

Tables (UUID PK, proper FKs, `created_at`/`updated_at`, indexes, RLS where appropriate, no auto-storing all WA messages):
`bot_config`, `bot_users`, `user_preferences`, `conversations`, `messages`, `plugin_registry`, `plugin_settings`, `usage_logs`, `scheduled_tasks`, `system_logs` (plus a `token_wallets` / `token_transactions` ledger table when entertainment/quota economy is introduced).

---

## 5. Security & Reliability Requirements

- Owner authentication is **fail-closed** (empty `OWNER_NUMBERS` / `OWNER_LIDS` = nobody is owner).
- Default `ALLOW_SELF_MESSAGES=false` + bounded sent-message ID cache to prevent reply loops.
- Reconnect with single-flight timer, exponential backoff + jitter, graceful shutdown on `SIGINT`/`SIGTERM`, and clear fatal log on `DisconnectReason.loggedOut` (401).
- Ignore `messages.upsert` history sync (`type !== 'notify'`) and `status@broadcast`.
- For later phases: rate limiting, request timeouts, retry with backoff, queue management, file size & MIME validation, input validation, SSRF protection.

---

## 6. Roadmap (Execute One Phase at a Time)

- **Phase 1 — Core Foundation:** Repo setup, TS, official Baileys v7+, QR pairing, SQLite session persistence, auto-reconnect, message handler, command parser, owner auth, logger, error isolation, `!ping` & owner-only `!status`.
- **Phase 2 — Plugin Architecture:** Plugin loader, command registry, middleware, permissions, plugin config, enable/disable, per-plugin logging.
- **Phase 3 — Supabase Integration:** Client, schema, migrations, user profile, plugin registry, usage tracking, persistent settings.
- **Phase 4 — AI Integration:** Adapter contract, external aggregator integration (only after user supplies API docs), AI chat, memory, model selection, vision/docs.
- **Phase 5 — Feature Expansion (Tier 1):** Downloader, sticker maker, media tools, search, utilities, network toolkit, productivity.
- **Phase 6 — Advanced Features (Tier 2–3):** Scheduler, automation, games/token economy, AI agent, monitoring.
- **Phase 7 — Deployment:** Docker, health checks, log rotation, security/recovery testing.

---

## 7. Working Protocol

- **Never implement multiple phases at once.** Finish and verify the current phase before moving on.
- **Before writing code for a phase:** briefly state the technical design, dependencies, files to create, module interactions, and risks.
- **After implementing:** list created/changed files, explain how to run and test, actually run `typecheck`, `build`, and unit tests for pure logic, and clearly separate what was **tested/passed** vs. what still needs **manual testing** (e.g., QR pairing on WhatsApp).
- **Never claim a feature works unless it has been tested.**