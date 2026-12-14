# Guildly

**Guildly** is an open-source, self-hosted, sovereign real-time community platform (combining the best of TeamSpeak and Discord) built for uncompromising privacy, ultra-low-latency WebRTC streaming, collaborative workspaces, atmospheric glassmorphism design, and hybrid local/LAN/cloud AI agents.

---

## Guildly vs. Discord

| Feature | Guildly | Discord |
| :--- | :--- | :--- |
| **Hosting & Data Ownership** | **100% Self-Hosted** (Docker, Node.js, or portable Windows `.exe` + Cloudflare Tunnel); all messages, media, and databases stay on your hardware | Centralized proprietary cloud; data stored and governed by Discord |
| **Pricing & Feature Paywalls** | **Free & open-source** — all features unlocked out of the box with no subscriptions or boosts | Freemium — high-res streaming, large uploads, custom themes, backgrounds, and longer messages require **Nitro** / **Server Boosts** |
| **Screen Share & Camera Quality** | Up to **Source / 1440p @ 60 FPS** screen share and **1080p @ 60 FPS** camera (admin-configurable guild ceilings) | **720p @ 30 FPS** free; 1080p / Source @ 60 FPS requires Nitro |
| **File Uploads & Message Length** | Admin-configurable up to **500 MB per file** (up to 10 files/message) and **20,000 characters** | **10 MB** free (up to 500 MB with Nitro); **2,000 characters** free (4,000 with Nitro) |
| **Camera Selection & Effects** | Live-swappable camera picker, self-hosted MediaPipe AI blur (continuous slider), 6 procedural scenes, and unlimited local custom backgrounds | Camera picker & basic blur free; custom virtual backgrounds require Nitro |
| **Audio Routing & Voice Controls** | Single or **simultaneous multi-device output routing**, live mic switcher with level tester, `0–200%` per-member voice & stream boost, and global Push-to-Talk | Single output device, `0–200%` per-member volume, Push-to-Talk |
| **Music Player & Soundboard** | **Built-in** room-synced local + YouTube music player with shared playlists, plus custom soundboard clips with no slot paywalls | Requires external third-party bots for music; extra soundboard slots gated by Server Boosts |
| **AI Agents & Long-Term Memory** | **Built-in Bot Studio** supporting local **Ollama**, LAN, OpenAI-compatible, Anthropic, and Gemini models with PostgreSQL semantic RAG memory | Requires building or inviting external third-party hosted bots |
| **Collaborative Workspaces** | **Built-in** live Voice Whiteboard (drawing, text, background images, live cursors), Canvas channels (Kanban board, shared Markdown scratchpad, bookmarks), and **Shared Calendar channels** (Month/Week/Agenda views, recurring events, RSVPs & reminders) | Limited to third-party Activities or external integrations |
| **Themes & Notification Sounds** | 6 editable 8-color auto-saved theme presets, unified UI/font scaling, and **custom uploaded audio cues** across 10 event types | Custom app themes require Nitro; fixed built-in notification sounds |
| **Backups & Portability** | Full-instance **Argon2id + AES-256-GCM** encrypted `.guildly` export, rolling snapshots, and one-click/CLI disaster recovery restore | No full server export/restore (GDPR personal data export only) |
| **Voice Architecture & Scale** | Peer-to-peer WebRTC mesh — ultra-low latency and zero cloud SFU cost, best suited for **friend groups, teams, and small-to-medium communities** | Massive centralized cloud SFUs built to scale to **huge public servers** (100k+ members) |
| **Client Platforms** | Web app, **installable PWA** (mobile-responsive + VAPID Web Push), and **Windows Desktop (Electron)** client | Web app, Windows/macOS/Linux desktop clients, and native iOS/Android apps |

---

## Key Capabilities

### 1. Sovereign Security, Cryptography & Governance
- **Argon2id Password Hashing**: State-of-the-art password derivation (`m = 19 MiB, t = 2, p = 1`).
- **RFC 6238 TOTP Two-Factor Authentication**: Six-digit TOTP with secrets encrypted at rest via **AES-256-GCM** using `HKDF-SHA256` derived subkeys.
- **HMAC-SHA256 Self-Authenticating Invites**: Invite links verified in constant time before hitting PostgreSQL.
- **64-bit `BigInt` Role-Based Access Control (RBAC) & Per-Channel Overwrites**: 25 granular permission flags, five protected built-in roles (`Admin`, `Moderator`, `Member`, default `Initiate`, and `AI Agent`), and Discord-style per-channel role & member permission overwrites (`Allow` / `Inherit` / `Deny`) with one-click Read-Only presets covering text, attachments, canvas editing, shared calendar events (`MANAGE_CALENDAR`), voice/stage, music, soundboard, and custom emoji management (`MANAGE_EMOJIS`).
- **Members & Governance Manager**: Dedicated administration console to monitor active members, review kicked/banned accounts, manage role assignments, generate one-time password reset links (with strict Owner → Admin → Non-Admin hierarchy and optional 2FA clearing), and execute permanent account purges.
- **Email-Free One-Time Password Resets & CLI Recovery**: Zero-SMTP account recovery via single-use, `SHA-256`-hashed reset links (`/reset-password`) with configurable expiry, automatic session revocation on completion, audit logging, and an offline `npm run reset-password` CLI escape hatch for instance owner lockouts.
- **AI Agent Protection**: Built-in bot accounts are immunized against accidental kicks, bans, or eviction.
- **Tamper-Evident Security Audit Log**: Indexed audit trail recording authentication, role modifications, channel management, bot configurations, and administrative actions.
- **Owner Guild Disband & Factory Reset**: Safe owner-only workflow to disband the guild or perform a complete instance factory reset with real-time session termination.

### 2. Real-Time WebSocket Gateway (`v1`), Rich Chat & Media
- **Multiplexed Gateway State Machine**: Single-connection real-time protocol (`HELLO` → `IDENTIFY` → `READY`) with per-socket token-bucket rate limiting and auto-reconnecting client architecture.
- **Rich Messaging**: Zero-XSS Markdown, syntax-highlighted code blocks, inline quoted replies, emoji reactions, message pins, 1-on-1 and Group DMs, instant `Ctrl+K` Command Palette search, and an expandable Help & Quick Reference modal (`Ctrl+/` or `?`).
- **Composer Autocomplete**: Keyboard-first Tab and Arrow navigation for `@` member and AI bot mentions.
- **OpenGraph Link Unfurling & Inline GIFs**: SSRF-protected link preview cards rendering titles, descriptions, site names, and hero images, plus inline animated GIF embeds (with automatic pause on window blur, hidden tabs, off-screen scroll, and `prefers-reduced-motion`) for direct `.gif` links, `og:image` GIFs, uploaded `.gif` attachments, and `klipy.com/gifs/...` URLs with dismiss controls for authors and moderators.
- **Klipy GIF Search Picker**: In-composer **GIF** button next to file uploads for browsing trending GIFs, searching Klipy, and sending animated GIFs in one click (configured via an encrypted in-UI key or `KLIPY_API_KEY`).
- **Guild Custom Emojis & Unified Emoji Picker**: Upload static (PNG, WebP, JPEG — auto-resized client-side to 128×128) and animated (GIF, animated WebP) guild custom emojis via single or bulk drag-and-drop in **Guild Settings → Custom Emojis** (`MANAGE_EMOJIS`, configurable max size & slot limits, included in Vault backups). Use them inline via `:shortcode:` with live autocomplete, in message reactions, with 48px jumbo rendering for emoji-only messages, hover tooltips, and a theme-native unified Emoji Picker (Frequently Used, Guild Custom, and categorized Standard emojis) in both the composer and reaction bar.
- **Native Custom Media Players**: Sovereign HTML5 video and audio players with playback speed controls, volume sliders, seek scrubbers, and responsive platform embeds (YouTube, Spotify, SoundCloud, Vimeo, TikTok, Twitch, Reddit).

### 3. WebRTC Voice, Video, Stage Channels & Soundboard
- **Serverless WebRTC Mesh Stage (`VOICE_STAGE`)**: Peer-to-peer DTLS-SRTP encrypted voice, camera video, and desktop/window screen sharing signaled directly over WebSocket with zero cloud SFU costs. Includes true WebRTC opt-in stream watching (`watch-prefs` signaling so streamers only encode/upload video and screen audio to peers who click **Watch** or **Watch Grid**), per-viewer adaptive receive quality hints (`Auto`, `Data Saver`, and `Always Full` modes in the **Streams** popover with OS `Save-Data` detection, asymmetric camera vs. text-legible screen-share downscaling, per-feed tier indicators, and automatic hidden-video pausing on tab/channel switch while keeping screen audio uninterrupted), a toggleable **Stats** overlay and clickable diagnostics popover displaying live inbound/outbound bitrate, configured caps, resolution, FPS, codec, packet loss, RTT, jitter, WebRTC `qualityLimitationReason` (`bandwidth`/`cpu`), and per-viewer upload breakdown, a **Streams** selector popover (`Others`, `All`, `None`, and per-stream checkboxes) with opt-in local camera/screen self-previews (hidden by default while broadcasting), a dynamic stage-filling multi-feed Grid View (`1×1` through `3×3` with full-frame camera framing and an admin-configurable concurrent streams-per-room cap), isolated per-application screen-share audio capture (Windows WASAPI Process Loopback on Desktop and `restrictOwnAudio` / `windowAudio` constraints on Web so voice chat and music never echo), automatic ICE reconnection recovery, non-blocking transceiver mid-role reconciliation, and seamless browser autoplay policy detection with a global one-click audio unlocker banner.
- **Microphone & Audio Controls**: Web Audio API voice-activity detection (`AudioContext` + `AnalyserNode`), live-swappable microphone input selection with an interactive mic level tester, single or simultaneous multi-device audio output routing (`setSinkId` + Web Audio fan-out across voice, screen-share audio, local music, soundboard, chat media, and sound cues), persistent mic audio during screen share, fullscreen video mode, and persistent `0–200%` per-member voice and screen-share audio volume controls (defaulting to `100%`) with Web Audio `GainNode` boost amplification, quick-mute (`0%` toggle), and one-click/double-click reset across the Member Profile Popout, Sidebar voice roster, and Voice Stage tiles.
- **Camera Selection, Blur, Virtual Backgrounds & Studio**: Live-swappable camera device selector with saved preferences and automatic default fallback, self-hosted MediaPipe AI selfie segmentation (`@mediapipe/tasks-vision`) and WebGL2 compositing for real-time background blur (`Light` 8px, `Strong` 18px, and continuous `4px–30px` slider), 6 procedural 1280×720 virtual environments, device-local IndexedDB custom image uploads, local self-view mirror toggle, and a Pre-Call Camera & Effects Studio modal.
- **Stage Host Full Channel Control**: Designated stage hosts hold full channel-scoped permissions (bypassing channel overwrites in their hosted stage), can edit channel name, topic, privacy, and per-role/member permission overwrites (including one-click **Listen-Only Stage** and **Make Read-Only** presets), and hold live moderation controls (Server Mute, Server Unmute, Move Member between voice rooms, Force Disconnect).
- **Collaborative Voice Whiteboard**: Real-time vector drawing board in voice stages featuring pen, pencil, highlighter, eraser, transparent draggable text boxes, background image uploads (diagrams, wireframes, game maps), dynamic user pointers/cursors, undo/redo, and WebSocket synchronization.
- **Sovereign Soundboard & FX Trigger Pad**: Community audio clip trigger pad with custom audio upload (.mp3, .wav, .ogg), 15-second duration cap, custom emoji + name, spam throttling (1s per-user rate limit), Web Audio API mix-in, individual volume controls, and RBAC governance (`USE_SOUNDBOARD`, `MANAGE_SOUNDBOARD`).
- **Custom Room Entry Sound Clips**: Each member with `USE_SOUNDBOARD` permission can upload a personal walk-up audio clip in **Settings → Audio & Video** (admin-configurable size/duration limits, default 5s / 1024 KB) that replaces the default join chime for everyone in the voice room on entry, complete with 10-second anti-spam cooldowns, shared room concurrency caps, host room-disable respect, a personal listener opt-out toggle ("Play others' entry clips"), and moderator clip-clearing with audit logs.
- **Sidebar Integration & Stage-Only Unread Indicator**: Hover buttons for instant voice join or text chat view, active room presence roster, mini audio dock, room switch confirmation modals, and a subtle unread dot and `@mention` badge on the Voice Lounge header's Chat toggle whenever messages arrive while in Stage Only mode.

### 4. Sovereign Music & Streaming Engine
- **Voice Stage Music Player**: Shared room audio player with safe default 20% volume levels, clock-skew compensated playback synchronization across remote peers, smooth pointer-captured seek scrubbing with commit-on-release, rate-limit hardened gateway transport, active voice-room membership enforcement (`MANAGE_VOICE_MUSIC` or channel Stage Host), and automatic queue cleanup after 1 minute when a room is empty.
- **Sovereign Custom Playlists**: Create personal and guild-wide shared playlists mixing local disk tracks and streaming sources. Features track inspection, drag-and-drop reordering, duplicate track prevention (by track ID, filename, or source URL), shuffle, and one-click "Save Room Queue as Playlist".
- **YouTube & URL Streaming**: Direct URL streaming for single tracks and complete YouTube playlists with metadata resolution (`youtube-playlist.ts`).
- **Consolidated Music Library**: Unified modal organizing local audio files (`.data/music` or `/music` volume mount) with embedded tag extraction (title, artist, album, genre), sorting/filtering by title, artist, album, genre, folder, and duration, and one-click "+ Queue All" for filtered results, alongside recent streaming history and custom playlists.

### 5. Atmospheric Theming & Spatial UI
- **Editable 8-Color Theme Presets (`Preset 1` – `Preset 6`)**: 6 pre-seeded atmospheric palettes that can be customized directly in-place by clicking any of the 8 color swatches (background, surface, primary accent, highlight glow, secondary flare, borders, text, and AI message bubbles) with instant auto-save and a frozen Live Typography Preview dock.
- **Typography & Unified Font Scaling**: Switch between Geist Sans, tech, monospace, geometric, and serif families with a unified Master Font & UI Scale (`11px–22px`) that synchronizes sizing across chat, channel headers, Kanban boards, Voice Stage, sidebars, and modals, plus a collapsible fine-tuning drawer for independent per-area overrides.
- **Full-Bleed Profile Banner Card**: Sidebar user footer unified into a full-bleed banner card with bottom-left avatar and status overlay.
- **Collapsible Channel Categories**: Organize channels into reorderable, collapsible categories with drag-and-drop organization and inline renaming.
- **Role-Based Member Hierarchy & Channel-Scoped Visibility**: Context panel places each accessible human member once under their highest-priority role (`Admin`, `Moderator`, custom roles, `Member`, and default `Initiate`, with custom role priority reordering in Role Manager), custom colors, badges, and presence indicators, while an expandable AI Agents tray renders full-width agent cards with custom avatars and banners when enabled for the channel, and the `AI Agent` role lists assigned agents directly.
- **Responsive Mobile Workspace (`< 768px`)**: Slide-over navigation and members/pins/notifications drawers, vertically stacked Voice Stage and Canvas split views, tap-to-reveal message actions, centered mobile popovers/profile cards, and horizontally scrollable settings/role/bot tabs while keeping the desktop and Electron experience unchanged.

### 6. Hybrid Local / LAN / Cloud AI Bot Studio (`@guildly-ai`)
- **Built-in Sovereign Assistant**: Out-of-the-box local assistant requiring zero external API keys.
- **Multi-Provider Architecture**: Connect **`ollama`** (localhost or bare LAN server IPs like `192.168.1.50`), **`openai-compatible`** (vLLM, LM Studio, OpenRouter), **`anthropic`**, and **`gemini`**.
- **Live Token-by-Token Streaming & Per-Channel Bot Controls**: Gateway streaming (`AI_STREAM_START` → `AI_STREAM_CHUNK` → `AI_STREAM_END`) with per-channel assigned bots (`Guild Default` or any specific bot) and a **Require @mention** toggle across Text, AI Room, Voice Stage chat, and Canvas channels—configurable from an interactive chat header pill popover, Channel Options, or Create Channel modal (with automatic fallback to the Guild Default Bot, direct reply-to-bot triggering, and smart-skip for human replies/mentions in auto-reply mode, while keeping DMs, Group DMs, and Announcement channels free of bot replies).
- **Long-Term Semantic Memory (`guild_memory`)**: Upgrades AI agents beyond naive sliding-window history with semantic recall across past channel conversations and project canvases using 768-dimensional Ollama embeddings (`nomic-embed-text`) stored natively as standard PostgreSQL `double precision[]` vectors and queried via pure PL/pgSQL cosine similarity (zero C extensions / `pgvector` not required, leaving shared databases completely untouched).
- **Bot Studio Memory & Isolation Controls**: Per-bot toggle for Memory Indexing, channel selection grid, asynchronous non-blocking message and canvas indexing, instant batched re-indexing, custom bot avatars/banners, and per-channel `Allow AI Agents` isolation toggles.
- **SSRF-Guarded AI Agent Tools**: Extensible tool execution (`channel_history`, `guild_overview`, `calendar_events`, `fetch_web_page`, `guild_memory`) guarded against internal network probing.

### 7. Interactive Web Canvas Channels (`CANVAS_WIDGET`) & Media Vault
- **Collaborative Project Board**: `#project-board` with a live 3-column Kanban Task Board, Shared Markdown Scratchpad, and Pinned Guild Bookmarks synchronized via `CANVAS_UPDATE`.
- **Local Disk Media Vault**: Self-contained file vault (`.data/uploads`) with `SHA-256` integrity digests, inline image lightbox previews, drag-and-drop uploads, clipboard paste, and permanent disk deletion when messages, channels, or composer drafts are removed.

### 8. Progressive Web App (PWA), Windows Desktop Client & Web Push
- **Installable PWA**: Service Worker offline shell (`sw.js`), web app manifest, custom application icons, and OS app badging for unread message counts.
- **True VAPID Web Push**: Full W3C Push API implementation with server-generated VAPID keys, delivering instant alerts to desktop and mobile OS notification centers even when the browser or tab is closed, respecting per-channel overrides (`All Messages`, `Only @mentions`, `Mute Channel`) with global Guild Mute and Do Not Disturb (`dnd`) master overrides.
- **Notification Center, Custom Sounds & Per-Channel Controls**: One-click guild muting, Do Not Disturb silence mode, per-channel header bell and sidebar right-click menus (`All Messages`, `Only @mentions`, and `Mute Channel` for `1 hour`, `8 hours`, or `until unmuted`), and customizable audio cues across 10 notification, chat, and voice events (`@Mentions`, `Direct Messages`, `Incoming Channel Messages`, `Message Sent`, `Voice Join/Leave`, `Mute/Unmute`, `Deafen/Undeafen`) with 10 built-in Web Audio presets, per-event Silent mode, and private server-backed custom audio uploads (`.mp3`, `.wav`, `.ogg`, `.webm`, `.m4a`, `.aac`) synced across devices.
- **Windows Desktop Client & Customizable Hotkeys**: Installable Electron client for Windows with unified Guildly icons across shortcuts, taskbar, system tray, and titlebar, titlebar & settings audio device controls (`desktop-config.json` persistence across servers and `speaker-selection` permission support), isolated per-application WASAPI Process Loopback screen-share audio (`guildly-audio-helper.exe`) that excludes Guildly voice & music from shared screens/windows, plus a dedicated **User Settings → Hotkeys** section (working globally on Desktop via Electron + Win32 Push-to-Talk hold hook and in-app on Web) covering Voice Activity / Push-to-Talk, Mute/Deafen, and Music Player controls (Play/Pause, Skip, Previous, Stop, Local Mute, Volume Up/Down, and Media keys).

---

## Quickstart (Zero-Docker Local Development)

Guildly includes an embedded PostgreSQL runner and unified dev launcher so you can run the entire stack locally with **Node.js >= 22** and zero external dependencies:

```bash
# 1. Install dependencies
npm install

# 2. Start the entire unified development environment
npm run dev
```

The unified dev launcher (`scripts/dev.mjs`) automatically:
- Boots embedded PostgreSQL on port `5433` (storing data in `.data/postgres`)
- Synchronizes the Prisma schema (`prisma db push`)
- Starts the Fastify API & WebSocket Gateway on port `4000`
- Starts the Next.js Web Client on port `3000`

Open **`http://localhost:3000`** — the first registered account automatically becomes the **Instance Owner & Administrator**.

### Granular Development Commands

If you prefer running services in separate terminals:

```bash
# Start embedded PostgreSQL database (port 5433)
npm run dev:db

# Push schema changes to the database
npx prisma db push --schema packages/server/prisma/schema.prisma

# Start the Fastify API + WebSocket Gateway (port 4000)
npm run dev:server

# Start the Next.js Web Client (port 3000)
npm run dev:client
```

---

## Production Self-Hosting

### Option A: One-Click Windows Portable Server (`GuildlyServer.exe` + Cloudflare Tunnel)

Host a full Guildly server directly from any Windows x64 PC with **zero installs** (no Docker, Node.js, PostgreSQL, or port-forwarding required):

1. Build the portable package (or extract a release zip):
   ```bash
   npm run build:launcher
   ```
2. Launch **`dist-launcher/GuildlyServer/GuildlyServer.exe`**.
3. The TUI automatically initializes Embedded PostgreSQL, starts the server & web app, opens a **Cloudflare Quick Tunnel** (`https://*.trycloudflare.com`), and copies your public share link to the clipboard.
   - Press **`[T]`** anytime inside the launcher to connect a persistent **Cloudflare Named Tunnel Token** + custom domain.

### Option B: Docker Compose (Fresh / Blank Database)

Guildly packages the Fastify API/WebSocket Gateway and Next.js Standalone app behind a single front-door reverse proxy on port `3000`. The included [`docker-compose.yml`](./docker-compose.yml) pairs it with a fresh `postgres:16-alpine` container and **automatically initializes a completely blank database on first boot**—no manual SQL scripts, `prisma db push`, or PostgreSQL extensions (`pgvector`, etc.) are required.

#### 1. Prerequisites
- **Docker Engine** and **Docker Compose v2** (`docker compose`).

#### 2. Create `.env`
Clone the repository (or download [`docker-compose.yml`](./docker-compose.yml) into an empty directory) and create a `.env` file alongside it:

```bash
# Generate a 32+ character master secret (pick either command):
openssl rand -base64 48
# or:
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Create `.env` with the required Docker variables:

```dotenv
# Required: PostgreSQL credentials for the bundled blank database
POSTGRES_USER=guildly_user
POSTGRES_PASSWORD=replace-with-a-strong-db-password
POSTGRES_DB=guildly_db

# Required: 32+ character master secret (HKDF key derivation & AES-256-GCM vault)
GUILDLY_SECRET=replace-with-your-generated-48-byte-secret

# Allowed browser origins (comma-separated). Add your domain or LAN IP if not using localhost.
ALLOWED_ORIGINS=http://localhost:3000,localhost:3000
# Public URL used when generating invite links
PUBLIC_URL=http://localhost:3000

# Optional
PORT=3000
TZ=UTC
```

> **Important:** Back up your `GUILDLY_SECRET` safely. It encrypts TOTP 2FA secrets, bot API keys, and instance-sealed backups at rest.

#### 3. Start the Stack
Start PostgreSQL and Guildly using the prebuilt image from GitHub Container Registry (`ghcr.io/ilriveril/guildly:latest`):

```bash
docker compose up -d
```

*(If you cloned the repository and want to build the image locally from source instead, run `docker compose up -d --build`.)*

You can follow the first-boot database initialization in the logs:

```bash
docker compose logs -f guildly
```

**What happens automatically on a blank database:**
1. `guildly-postgres` boots an empty PostgreSQL 16 database and passes its `pg_isready` health check.
2. On container startup, `scripts/start-unified.mjs` automatically runs `prisma migrate deploy` to create all tables and apply every migration.
3. On first boot, the server automatically seeds the default guild, built-in roles (`Admin`, `Moderator`, `Member`, `Initiate`, `AI Agent`), starter channels (`#general`, `#announcements`, `#ai-sandbox`, `#project-board`, Voice Stage), the `@guildly-ai` bot, VAPID Web Push keys, and the pure PL/pgSQL semantic-memory functions.

Look for `Database migrations are up to date.` and `Unified production container listening on http://0.0.0.0:3000` in the logs.

#### 4. First-Run Setup
Open **`http://localhost:3000`** (or your configured `PUBLIC_URL`):
- **Starting fresh:** Register the first account — it is automatically promoted to **Instance Owner & Administrator**. Subsequent registrations require an invite link unless `REGISTRATION=open` is set.
- **Migrating from another instance:** Click **"Restore from Backup"** on the initial `/register` screen to upload an encrypted `.guildly` archive directly into the blank database without creating a throwaway account.

#### Using an External Blank PostgreSQL Database (Optional)
If you prefer connecting to an existing PostgreSQL server instead of the bundled `postgres` container:
1. Create a blank database and user (no superuser privileges or extensions like `pgvector` are needed):
   ```sql
   CREATE USER guildly_user WITH PASSWORD 'replace-with-a-strong-db-password';
   CREATE DATABASE guildly_db OWNER guildly_user;
   ```
2. Remove the `postgres` service and `depends_on` block from `docker-compose.yml` and set `DATABASE_URL` to your external server:
   ```dotenv
   DATABASE_URL=postgresql://guildly_user:replace-with-a-strong-db-password@your-postgres-host:5432/guildly_db?schema=public
   ```
3. Start the `guildly` container — it will run `prisma migrate deploy` and seed the empty database automatically on first boot.

#### Persistent Volumes, Updating & Reverse Proxy Notes
- **Volumes:** `docker-compose.yml` persists data across container recreations using four named volumes:
  - `guildly_pgdata` (`/var/lib/postgresql/data`) — PostgreSQL database
  - `guildly_uploads` (`/app/.data/uploads`) — chat attachments, avatars, banners, custom emojis, soundboard clips, and `guild-limits.json`
  - `guildly_backups` (`/app/.data/backups`) — rolling Vault snapshots
  - `guildly_music` (`/music`) — local audio tracks for the Voice Stage Music Player (you can swap this for a host bind mount such as `/path/to/music:/music:ro`)
- **Updating:** Pull the latest image and recreate the container; any new database migrations apply automatically on startup:
  ```bash
  docker compose pull && docker compose up -d
  ```
- **Reverse Proxy (Caddy / Nginx / Nginx Proxy Manager):** Proxy both HTTP and WebSocket (`Upgrade` / `Connection` headers) traffic to port `3000`, set `ALLOWED_ORIGINS` and `PUBLIC_URL` to your `https://` domain (e.g. `https://guildly.example.com`), and enable WebSockets support on your proxy host.

### Key Environment Variables

| Variable | Description | Default |
| :--- | :--- | :--- |
| `PORT` | Public HTTP & WebSocket port | `3000` |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://...` |
| `GUILDLY_SECRET` | 32+ character key for HKDF derivation & AES-256-GCM vault | *Required* |
| `ALLOWED_ORIGINS` | Comma-separated allowed origins or wildcards (e.g. `*.mydomain.com,localhost:3000`) | `http://localhost:3000` |
| `FORCE_HTTPS` | Opt-in HTTP→HTTPS redirect & `Strict-Transport-Security` (HSTS) header (keep `false` for localhost/LAN) | `false` |
| `EMBEDDING_API_ENDPOINT` | Ollama API base endpoint for semantic memory embeddings | `http://127.0.0.1:11434` |
| `EMBEDDING_MODEL` | Ollama embedding model name | `nomic-embed-text` |
| `KLIPY_API_KEY` | Optional Klipy developer API key for GIF search and `klipy.com` link embeds (also configurable in-app) | *(unset)* |
| `MUSIC_DIR` | Directory path containing local audio tracks | `/music` |
| `TZ` | Container timezone | `America/New_York` |
| `MAX_ATTACHMENT_MB` | Default max chat/whiteboard attachment size in MB (`1–500`, live-overridable in **Guild Settings → 🎚️ Media & Limits**) | `25` |
| `MAX_ATTACHMENTS_PER_MESSAGE` | Default max files per chat message (`1–10`) | `8` |
| `MAX_AVATAR_MB` | Default max user/bot avatar size in MB (`1–25`) | `8` |
| `MAX_BANNER_MB` | Default max profile/guild banner size in MB (`1–50`) | `15` |
| `MAX_SOUNDBOARD_KB` | Default max soundboard audio clip size in KB (`128–10240`) | `2048` |
| `MAX_SOUNDBOARD_DURATION_SEC` | Default max soundboard clip duration in seconds (`1–30`) | `10` |
| `MAX_NOTIFICATION_SOUND_KB` | Default max personal notification sound upload size in KB (`64–5120`) | `1024` |
| `MAX_NOTIFICATION_SOUND_DURATION_SEC` | Default max personal notification sound duration in seconds (`0.5–15`) | `5` |
| `MAX_NOTIFICATION_SOUNDS_PER_USER` | Default max custom notification sounds stored per user (`1–50`) | `20` |
| `MAX_MESSAGE_LENGTH` | Default max chat message character length (`500–20000`) | `4000` |
| `MAX_BACKUP_UPLOAD_MB` | Default max backup archive upload size in MB (`50–500`) | `250` |
| `MAX_SCREEN_SHARE_RESOLUTION` | Guild ceiling for screen sharing (`720p`, `1080p`, `1440p`, `source`) | `source` |
| `MAX_SCREEN_SHARE_FPS` | Guild ceiling for screen-share frame rate (`15`, `30`, `60`) | `60` |
| `MAX_CAMERA_RESOLUTION` | Guild ceiling for camera resolution (`480p`, `720p`, `1080p`) | `1080p` |
| `MAX_CAMERA_FPS` | Guild ceiling for camera frame rate (`24`, `30`, `60`) | `60` |
| `MAX_CONCURRENT_STREAMS_PER_ROOM` | Default max simultaneous cameras & screen shares per voice room (`1–9`) | `6` |

> **Notes for Docker & Reverse-Proxy Deployments:**
> - All 16 `MAX_*` variables seed initial guild defaults on boot and can be changed live without restarting via **Guild Settings → 🎚️ Media & Limits** (saved in `UPLOAD_DIR/guild-limits.json` inside the persistent uploads volume).
> - If deploying behind Nginx Proxy Manager or another reverse proxy and raising upload/backup limits, raise the proxy request body cap as well (e.g. `client_max_body_size 750m;` to cover base64-encoded 500 MB backup restores and 500 MB attachments).

---

## Sovereign Vault & Disaster Recovery

Guildly includes full disaster recovery tooling allowing complete instance export, encrypted portability across servers, and offline command-line restoration:

### 1. Web Admin UI & First-Run Setup ("Vault & Backups")
- **First-Run Bootstrap Restore (`/register`)**: On fresh installations (`needsSetup: true`), instance owners can restore directly from a `.guildly` backup archive before initial registration via the **"Restore from Backup"** toggle, immediately restoring all accounts, channels, roles, media, and embeddings without creating a throwaway account.
- **In-App Vault & Backups**: Instance administrators can navigate to **Guild Settings &rarr; Vault & Backups** to:
  - **Export & Download Archive (`.guildly` / `.tar.gz`)**: Encrypted with **Argon2id + AES-256-GCM** using a user-chosen Recovery Passphrase (minimum 6 characters) for universal portability across any machine or operating system. Includes semantic vector embeddings (`messageEmbeddings` and `canvasEmbeddings`).
  - **Disaster Recovery Restore**: Upload an archive directly through the browser. Restores atomically, transparently re-keys TOTP 2FA and Bot API keys to the new server's secret, invalidates in-memory caches, and takes an automatic safety rollback snapshot first.
  - **Rolling Automated Snapshots**: Configure periodic daily/weekly snapshots with automated retention pruning.

### 2. Standalone Offline CLI Tooling
Backup and restore commands run directly against PostgreSQL and the uploads vault even when the Fastify web server is stopped:

```bash
# Create an encrypted backup archive (interactive prompt for passphrase or instance secret)
npm run backup

# Create a sealed local snapshot using GUILDLY_SECRET
npm run backup -- --instance-secret

# Create a passphrase-encrypted portable backup
npm run backup -- --passphrase "YourSecurePassphrase123!"

# Execute disaster recovery restore directly from an archive
npm run restore -- path/to/backup.guildly.tar.gz

# Execute restore with non-interactive confirmation
npm run restore -- path/to/backup.guildly.tar.gz --passphrase "YourSecurePassphrase123!" --confirm

# List human accounts or generate a one-time password reset link (owner/account lockout recovery)
npm run reset-password -- --list
npm run reset-password -- <username>
npm run reset-password -- <username> --clear-totp --ttl-minutes=60
```

---

## Verification & Testing

```bash
npm run typecheck   # Type-check @guildly/shared, @guildly/server, and @guildly/client
npm run lint        # Run ESLint across packages
npm test            # Run Vitest unit and integration test suites
```

---

## Architecture & Contributing

- **[ARCHITECTURE.md](./ARCHITECTURE.md)**: Deep dive into the monorepo layout, cryptography vault, WebSocket protocol, WebRTC voice stage, and production container design.
- **[CONTRIBUTING.md](./CONTRIBUTING.md)**: Extensibility guides for adding AI Agent Tools, Interactive Chat Widgets, Help Reference Sections, and 64-bit Permission Flags.
