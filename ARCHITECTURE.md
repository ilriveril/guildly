# Guildly — System Architecture

**Guildly** is a self-hosted, sovereign real-time community platform designed around five core pillars:
1. **Security, Cryptography & Data Sovereignty**: One instance = one sovereign community. Secrets are encrypted at rest with AES-256-GCM, passwords hashed with Argon2id, and all real-time events guarded by 64-bit RBAC.
2. **Ultra-Low-Latency Real-Time Streaming**: Single-connection WebSocket gateway (`v1`) with per-socket token-bucket rate limiting, event bus pub/sub, and peer-to-peer WebRTC voice/video mesh stages with zero external cloud SFU dependencies.
3. **Hybrid Local + Cloud AI Native**: Native support for local/LAN LLMs (Ollama IPs, vLLM, LM Studio) and cloud providers (OpenAI, Anthropic, Gemini) with live token-by-token streaming and SSRF-protected tool execution.
4. **Atmospheric & Spatial User Experience**: Multi-theme visual profiles, responsive glassmorphism, collaborative voice stage whiteboards, sovereign soundboards, custom playlists, and installable PWA with True VAPID Web Push.
5. **Contributor-First Modular Extensibility**: Adding a new Interactive Chat Widget, AI Agent Tool, Help Section, or 64-bit Permission requires creating a single self-contained entry with minimal boilerplate.

---

## 1. Monorepo Package Layout

```text
Guildly/
├── packages/
│   ├── shared/                 # @guildly/shared — Isomorphic contracts, Zod schemas, 64-bit RBAC & Gateway ops
│   │   └── src/
│   │       ├── permissions.ts  # 64-bit BigInt permission flags, channel visibility & stage manager evaluators
│   │       ├── models.ts       # Wire DTOs, Zod input validation schemas & domain entities
│   │       ├── events.ts       # WebSocket Gateway v1 ClientFrame & ServerFrame definitions (whiteboard, music, soundboard)
│   │       ├── extensions.ts   # Interactive Widget, AI Bot & Webhook contracts
│   │       ├── music.ts        # Playlist, track, and music streaming types
│   │       └── voice-quality.ts # Per-viewer adaptive WebRTC quality tier & asymmetric encoding contracts
│   │
│   ├── server/                 # @guildly/server — Fastify 5 API, WebSocket Gateway, AI Runtime & Prisma
│   │   ├── prisma/
│   │   │   └── schema.prisma   # PostgreSQL schema (Guild, User, Session, PasswordResetToken, Role, Category, Channel, ChannelPermissionOverwrite, Message, Attachment,
│   │   │                       #   ChannelCanvas, ChannelNotificationSetting, UserNotificationSound, UserNotificationSoundPreference, UserEntrySound,
│   │   │                       #   AuditLog, BotConfig, Webhook, GuildBan, PushSubscription, SoundboardSound, CustomEmoji, Playlist,
│   │   │                       #   MessageEmbedding, CanvasEmbedding)
│   │   └── src/
│   │       ├── auth/           # Argon2id password hashing, HKDF + AES-256-GCM vault, RFC 6238 TOTP, HMAC invites, Sessions
│   │       ├── ai/             # Multi-provider streaming adapter (builtin, ollama, openai-compatible, anthropic, gemini)
│   │       ├── extensions/     # Modular registries:
│   │       │   ├── ai-tools/   # AI Agent tools (channel_history, guild_overview, calendar_events, fetch_web_page, guild_memory)
│   │       │   └── widgets/    # Interactive widget action handlers (link preview dismissal)
│   │       ├── gateway/        # WebSocket Gateway v1 state machine, token bucket limiter & audience filtering
│   │       ├── http/           # REST routes:
│   │       │   ├── auth.ts     # Registration, login, TOTP 2FA, one-time password reset verification/completion, session lifecycle
│   │       │   ├── guild.ts    # Guild info, channels, categories, member moderation (kick, ban, purge)
│   │       │   ├── roles.ts    # 64-bit RBAC role CRUD, custom role priority reordering, and member role assignments
│   │       │   ├── music.ts    # Voice music playback, YouTube streams, and custom playlists CRUD
│   │       │   ├── soundboard.ts # Soundboard sound listing, upload, rename, and deletion
│   │       │   ├── emojis.ts   # Guild custom emoji listing, upload, rename, and deletion (MANAGE_EMOJIS)
│   │       │   ├── notifications.ts # VAPID public key, Web Push subscriptions, guild mute, per-channel overrides (`PUT /api/channels/:channelId/notifications`), and private user notification sounds & preferences (`/api/notifications/sounds*`)
│   │       │   ├── settings.ts # Guild settings, profile banner, member governance, admin password reset links, disband guild / factory reset
│   │       │   ├── backup.ts   # Sovereign backup export stream, local/upload disaster recovery, automated schedule
│   │       │   ├── uploads.ts  # Media vault uploads, downloads, and SSRF-safe link preview unfurling
│   │       │   ├── gifs.ts     # Klipy GIF trending/search proxy and encrypted guild API key configuration
│   │       │   ├── bots.ts     # Bot studio CRUD, API keys, provider configuration
│   │       │   ├── canvas.ts   # Interactive web canvas state synchronization
│   │       │   ├── dms.ts      # Direct message channels and participant management
│   │       │   └── webhooks.ts # Incoming HMAC-signed webhooks
│   │       ├── realtime/       # Real-time state managers:
│   │       │   ├── bus.ts          # EventBus pub/sub distribution
│   │       │   ├── presence.ts     # User online/idle/dnd presence tracking
│   │       │   ├── voice.ts        # VoiceRoomManager (WebRTC peer signaling, host permissions)
│   │       │   ├── whiteboard.ts   # VoiceWhiteboardManager (vector strokes, text, pointers, undo)
│   │       │   ├── soundboard.ts   # VoiceSoundboardManager (audio clip broadcast, spam throttling)
│   │       │   └── music.ts        # VoiceMusicManager (track queue, playback states, playlists)
│   │       └── services/       # Core domain services:
│   │           ├── guild.ts        # Guild lifecycle, dynamic limits (guild-limits.json), category reordering, disband logic
│   │           ├── attachments.ts  # Permanent media/attachment unlinking on message, composer, and channel deletion
│   │           ├── backup/         # BackupService, schema-aware snapshot & restore engines, AES-256-GCM vault, POSIX tar
│   │           ├── messages.ts     # Message persistence, replies, pins, reactions
│   │           ├── emojis.ts       # Custom emoji DTOs, shortcode-to-token resolution, and animation detection
│   │           ├── semantic-memory.ts # Pure PostgreSQL semantic memory (Ollama embeddings, PL/pgSQL cosine similarity)
│   │           ├── audit.ts        # Tamper-evident Security Audit Log recorder
│   │           ├── avatar-upload.ts # Shared base64/data-URI image decoding & avatar/banner persistence
│   │           ├── audio-metadata.ts # Embedded audio tag extraction (ID3v1/v2, FLAC, Ogg, MP4/M4A)
│   │           ├── music-library.ts # Local disk audio scanning, folder indexing, and filter/sort queries
│   │           ├── voice-music-commands.ts # Shared voice music command validation, track resolution & playback state updates
│   │           ├── youtube-playlist.ts # Direct YouTube video & playlist stream resolution
│   │           ├── push-notification.ts # True VAPID Web Push delivery service
│   │           ├── notification-sounds.ts # Private user notification sound magic-byte validation, DTOs & cleanup
│   │           ├── serializers.ts  # DTO transformation and privacy sanitization
│   │           ├── klipy.ts        # Klipy GIF API client, slug resolver, and AES-256-GCM guild key storage
│   │           └── unfurler/       # OpenGraph parser, GIF/media detector, SSRF IP guard, and LRU cache
│   │
│   ├── client/                 # @guildly/client — Next.js App Router, React 19, Tailwind v4 & Zustand
│   │   └── src/
│   │       ├── app/            # App Router (workspace, login, register, reset-password, service worker registration)
│   │       ├── components/
│   │       │   ├── chat/       # ChatStream, Markdown renderer, media players (video, audio, embeds)
│   │       │   ├── voice/      # WebRTC VoiceStage, AudioDevicesPanel, VoiceWhiteboard, SoundboardDrawer, VoiceMusicPlayer, VoiceMusicPlaylists
│   │       │   ├── canvas/     # Interactive Web Canvas (Kanban Task Board, Shared Markdown, Bookmarks)
│   │       │   ├── widgets/    # WidgetRegistry (WebhookCard, LinkPreview, Attachment)
│   │       │   ├── desktop/    # DesktopShell, DesktopSettingsModal, DesktopScreenPickerModal
│   │       │   ├── hotkeys/    # Global HotkeyListener (Web/in-app keyboard & PTT handler)
│   │       │   ├── modals/     # Studios & Popups (Help, GuildSettings, NotificationSoundsTab, HotkeysSettingsTab, BotStudio, RoleManager, ChannelAccess, TOTP, Soundboard, Playlists)
│   │       │   ├── layout/     # Channel & Category Sidebar, full-bleed user profile banner card, mini audio dock
│   │       │   ├── members/    # ContextPanel (role hierarchy, hoisted groups, member cards)
│   │       │   ├── notifications/ # NotificationCenter popover, ChannelNotificationMenu & header bell, sound fx, toast alerts
│   │       │   └── pwa/        # PwaProvider, Service Worker registration, OS badging
│   │       ├── lib/            # API client, WebRTCManager, AudioAutoplayManager, AudioOutputRouter, SoundboardAudio, GatewayClient, PWA utilities, hotkeys.ts, desktop-bridge.ts, desktop-screen-audio.ts
│   │       └── stores/         # Zustand state stores:
│   │           ├── guild-store.ts         # Core workspace, active channel, channels, messages, members
│   │           ├── appearance-store.ts    # Multi-theme atmospheric system, independent chat & sidebar font scaling
│   │           ├── audio-devices-store.ts # Audio input & single/multi-device output selection with desktop IPC sync
│   │           ├── hotkeys-store.ts       # Customizable Voice, PTT & Music Player hotkeys with desktop sync
│   │           ├── soundboard-store.ts    # Soundboard sounds list, playback volume, trigger state
│   │           └── voice-music-store.ts   # Voice music queue, active track, custom playlists
│   │
│   └── desktop/                # @guildly/desktop — Electron Windows desktop client, system tray, global shortcuts, Win32 PTT & WASAPI per-app audio helpers & resedit PE icon patcher
│
└── scripts/
    ├── lib/unified-proxy.mjs   # Shared HTTP & WebSocket front-door proxy factory
    ├── dev.mjs                 # Unified dev launcher (embedded PostgreSQL, Prisma sync, Fastify, Next.js)
    ├── dev-db.mjs              # Standalone embedded PostgreSQL runner (port 5433)
    ├── backup-cli.ts / backup.mjs   # Offline database & media vault snapshot generator
    ├── restore-cli.ts / restore.mjs # Offline disaster recovery restoration tool with secret re-keying
    ├── reset-password-cli.ts / reset-password.mjs # Offline CLI generator for one-time owner/user password reset links
    ├── start-unified.mjs       # Production container front-door proxy (port 3000)
    ├── generate-desktop-icons.mjs   # Windows desktop .ico (BMP DIB + 256px PNG) & tray icon generator
    └── generate-pwa-icons.mjs  # PWA app icon generator (192x192, 512x512, maskable)
```

---

## 2. Security, Cryptography & Governance Architecture

| Subsystem | Implementation | Location |
| :--- | :--- | :--- |
| **Password Hashing** | **Argon2id** (`m = 19 MiB, t = 2, p = 1`) | `packages/server/src/auth/password.ts` |
| **Key Derivation** | **HKDF-SHA256** deriving isolated subkeys (`invite-signing`, `totp-encryption`, `bot-api-keys`, `vapid-keys`) from `GUILDLY_SECRET` | `packages/server/src/auth/crypto.ts` |
| **Secrets at Rest** | **AES-256-GCM** (`iv.authTag.ciphertext`) for user TOTP secrets and AI Bot provider API keys | `packages/server/src/auth/crypto.ts` |
| **Two-Factor Auth** | **RFC 6238 TOTP** (SHA-1, 6 digits, 30s window, ±1 step skew tolerance) | `packages/server/src/auth/totp.ts` |
| **Invite Tokens** | Self-authenticating `<nonce>.<hmac-sha256>` verified in constant time before any DB lookup | `packages/server/src/auth/invites.ts` |
| **Sessions** | 256-bit opaque cookie (`guildly_session`, `httpOnly`, `SameSite=Lax`); only `SHA-256(token)` is stored in PostgreSQL | `packages/server/src/auth/session.ts` |
| **Password Resets** | Email-free, single-use 256-bit reset links (`PasswordResetToken`, `SHA-256` hashed at rest) with Owner → Admin → Non-Admin hierarchy, optional TOTP clearing, atomic claim + session revocation, and offline CLI recovery | `packages/server/src/http/routes/settings.ts`, `auth.ts`, `scripts/reset-password-cli.ts` |
| **SSRF Protection** | Multi-layer IP guard (`ssrf-guard.ts`): validates scheme, resolves DNS ahead of time, and blocks loopback (`127.0.0.0/8`, `::1`), RFC 1918 private subnets, link-local, multicast, and cloud metadata (`169.254.169.254`) | `packages/server/src/services/unfurler/ssrf-guard.ts` |
| **Web Push Crypto** | **RFC 8292 / RFC 8291** VAPID authentication and HKDF + AES-128-GCM payload encryption using instance-generated P-256 elliptic curve key pairs | `packages/server/src/services/push-notification.ts` |
| **Security Audit Log** | Tamper-evident, indexed audit trail for authentication, member kicks/bans, role changes, channel creations/deletions, bot reconfigurations, and settings updates | `packages/server/src/services/audit.ts` |
| **Governance & Moderation** | Active, kicked, and banned member tracking; permanent account purging; bot eviction immunity protecting AI agents from accidental bans | `packages/server/src/http/routes/guild.ts` |
| **Disaster Recovery Vault** | Pure TypeScript schema-aware JSON snapshot engine + Argon2id/AES-256-GCM vault with universal recovery passphrase encryption, semantic embedding preservation, first-run bootstrap restoration on `/register`, transparent TOTP & bot secret re-keying across servers, automated rolling snapshots, and offline CLI restore | `packages/server/src/services/backup/` |

### 64-Bit Role-Based Access Control (RBAC)

Permissions are represented as a 64-bit BigInt bitfield, serialized as decimal strings over JSON:

```ts
export const Permissions = {
  ADMINISTRATOR:      1n << 0n,
  MANAGE_GUILD:       1n << 1n,
  MANAGE_CHANNELS:    1n << 2n,
  MANAGE_ROLES:       1n << 3n,
  VIEW_CHANNEL:       1n << 4n,
  SEND_MESSAGES:      1n << 5n,
  // 1n << 6n reserved
  ATTACH_FILES:       1n << 7n,
  INTERACT_WIDGETS:   1n << 8n,
  TRIGGER_AI_BOTS:    1n << 9n,
  MANAGE_WEBHOOKS:    1n << 10n,
  CREATE_INVITES:     1n << 11n,
  MANAGE_MESSAGES:    1n << 12n,
  MANAGE_BOTS:        1n << 13n,
  CONNECT_VOICE:      1n << 14n,
  SPEAK_VOICE:        1n << 15n,
  STREAM_VIDEO:       1n << 16n,
  // 1n << 17n reserved
  MANAGE_VOICE_MUSIC: 1n << 18n,
  MODERATE_MEMBERS:   1n << 19n,
  // 1n << 20n reserved
  USE_SOUNDBOARD:     1n << 21n,
  MANAGE_SOUNDBOARD:  1n << 22n,
  MANAGE_CANVAS:      1n << 23n,
} as const;
```

Effective guild permissions are computed by bitwise ORing all assigned roles. Per-channel effective permissions (`computeChannelPermissions` in `@guildly/shared`) layer Discord-style `ChannelPermissionOverwrite` entries (`ROLE` and `MEMBER` allow/deny bitfields) on top of guild permissions in order: default `Initiate` role overwrite → other assigned role overwrites (allow beats deny) → member-specific overwrite, restricted strictly to channel-scoped flags (`CHANNEL_OVERWRITE_PERMISSIONS`). `ADMINISTRATOR` automatically satisfies all permission checks and bypasses channel-level overwrites and access gates. Private guild channels grant access via member (`participantIds`), stage host (`managerUserIds`), admins/`MANAGE_CHANNELS`, or an explicit `ALLOW VIEW_CHANNEL` overwrite, with per-channel `allowAiAgents` isolation governing bot replies and semantic memory indexing/recall; private `VOICE_STAGE` rooms also withhold `CONNECT_VOICE` by default, and reading or participating in a voice room's text chat (`canReadChannelMessages`) requires `CONNECT_VOICE` so view-only members only see the room and its active roster. `ANNOUNCEMENT` channels default to read-only for members without `MANAGE_CHANNELS` unless granted `SEND_MESSAGES` via an overwrite. For stage channels (`VOICE_STAGE`), designated stage hosts hold full channel-scoped permissions inside their hosted stage (bypassing channel overwrites), can edit channel name, topic, access, and permission overwrites, and hold live moderation capabilities (server mute, server unmute, force disconnect).

#### Built-In Role Hierarchy & Presets

All guilds provision five protected built-in roles (non-deletable, non-renamable, reconciled on startup via `GuildService.ensureBuiltinRoles`):

| Role | Default | Position | Default Permission Preset |
| :--- | :--- | :--- | :--- |
| **Admin** | No | `100` | `ALL_PERMISSIONS` (always retains full access) |
| **Moderator** | No | `20` | `DEFAULT_MODERATOR_PERMISSIONS` (`Member` preset + `MANAGE_CHANNELS`, `MANAGE_ROLES`, `MANAGE_MESSAGES`, `MANAGE_CANVAS`, `MANAGE_WEBHOOKS`, `MODERATE_MEMBERS`, `MANAGE_SOUNDBOARD`) |
| **Member** | No | `10` | `DEFAULT_MEMBER_PERMISSIONS` (`Initiate` preset + `USE_SOUNDBOARD`, `MANAGE_VOICE_MUSIC`, `STREAM_VIDEO`, `CREATE_INVITES`, `TRIGGER_AI_BOTS`, `ATTACH_FILES`, `MANAGE_CALENDAR`) |
| **AI Agent** | No | `50` | `DEFAULT_AI_AGENT_PERMISSIONS` (`VIEW_CHANNEL`, `SEND_MESSAGES`; automatically managed for bots) |
| **Initiate** | Yes | `0` | `DEFAULT_INITIATE_PERMISSIONS` (`VIEW_CHANNEL`, `SEND_MESSAGES`, `INTERACT_WIDGETS`, `CONNECT_VOICE`, `SPEAK_VOICE`) |

Custom roles can be created and reordered amongst themselves (`PATCH /api/roles/reorder`) between `Moderator` and `Member`.

---

## 3. Real-Time WebSocket Gateway Protocol (`v1`)

All real-time communications multiplex across a single authenticated WebSocket connection at `/gateway`:

### Handshake & Session Management
1. **`HELLO`**: Server sends heartbeat interval (25,000ms) and gateway version (`1`).
2. **`IDENTIFY`**: Client authenticates using the `httpOnly` session cookie (or explicit bot token).
3. **`READY`**: Server returns a permission-filtered `GuildSnapshot` containing categories, channels, members, roles, soundboard sounds, and active voice participant states.

### Client-to-Server Opcodes (`ClientOp`)

| Opcode | Description |
| :--- | :--- |
| `IDENTIFY` | Authenticate the socket connection |
| `HEARTBEAT` | Periodic client keep-alive ping |
| `MESSAGE_SEND` | Dispatch chat message with optional attachments, replies, or client nonce |
| `MESSAGE_EDIT` | Edit message content |
| `MESSAGE_DELETE` | Delete message |
| `MESSAGE_PIN` | Pin or unpin a message |
| `MESSAGE_REACT` | Toggle emoji reaction |
| `TYPING_START` | Ephemeral typing indicator |
| `CHANNEL_SWITCH` | Inform server of active channel view |
| `PRESENCE_SET` | Update user status (`online`, `idle`, `dnd`) |
| `PRESENCE_ACTIVITY` | Report per-connection idle/active state for 5-minute auto-idle |
| `VOICE_JOIN` | Join a WebRTC voice stage room |
| `VOICE_LEAVE` | Depart active voice stage |
| `VOICE_STATE_SET` | Update mic, deafened, speaking, camera, or screen share states |
| `VOICE_SIGNAL` | WebRTC signaling relay (`offer`, `answer`, `ice-candidate`) |
| `VOICE_MODERATION` | Stage host action (`server_mute`, `server_unmute`, `disconnect`) |
| `VOICE_WHITEBOARD_ACTION` | Vector stroke, text element, background upload, pointer, or undo action |
| `VOICE_SOUNDBOARD_PLAY` | Trigger a community soundboard audio clip |
| `VOICE_MUSIC_COMMAND` | Control voice music playback (play, pause, skip, seek, playlists, shuffle) |

### Server-to-Client Events (`ServerOp`)

| Opcode | Payload Summary |
| :--- | :--- |
| `HELLO` | Heartbeat interval and protocol version |
| `READY` | Full permission-filtered guild snapshot and session ID |
| `MESSAGE_CREATE` / `UPDATE` / `DELETE` | Live message synchronization with widget metadata |
| `TYPING_START` / `PRESENCE_UPDATE` | Member activity and status indicators |
| `CHANNEL_CREATE` / `UPDATE` / `DELETE` | Dynamic channel hierarchy updates |
| `CHANNEL_NOTIFICATION_UPDATE` | User-scoped per-channel notification override sync across sessions |
| `NOTIFICATION_SOUNDS_UPDATE` | User-scoped custom notification sound library & per-event preference sync |
| `CATEGORY_UPSERT` / `REORDER` / `DELETE` | Collapsible channel category modifications |
| `ROLE_UPSERT` / `ROLE_DELETE` / `ROLES_REORDER` | Dynamic role, priority ordering, and permission bitfield updates |
| `MEMBER_JOIN` / `UPDATE` / `REMOVE` | Membership lifecycle events (joins, kicks, bans) |
| `BOTS_UPDATE` | Guild AI bot summary list updates (create, edit, enable/disable, default change, delete) |
| `VOICE_STATE_UPDATE` | Room participant list, speaking flags, and video states |
| `VOICE_FORCE_DISCONNECT` | Target member evicted from voice stage by a moderator |
| `VOICE_FORCE_MOVE` | Target member moved to another voice stage by a moderator or dual-room host |
| `VOICE_WHITEBOARD_UPDATE` | Synchronized collaborative drawing canvas state |
| `VOICE_SOUNDBOARD_TRIGGER` | Real-time soundboard audio broadcast to room members |
| `SOUNDBOARD_SOUND_CREATE` / `DELETE` | Soundboard audio asset registry updates |
| `VOICE_ENTRY_SOUND_PLAY` | Personal room entry clip broadcast when a member joins a voice room |
| `USER_ENTRY_SOUND_UPDATE` | Member room entry clip upload, toggle, removal, or moderator clear sync |
| `VOICE_MUSIC_UPDATE` | Room music player status, current track, queue, and mode |
| `AI_STREAM_START` / `CHUNK` / `END` | Token-by-token LLM generation streaming |
| `CANVAS_UPDATE` | Synchronized Kanban, Markdown scratchpad, and bookmark state |
| `CALENDAR_UPDATE` | Real-time calendar event creation, edits, deletions, and RSVP updates |
| `CALENDAR_REMINDER` | Scheduled in-app reminder notification for upcoming RSVP'd calendar events |
| `GUILD_RESET` | Guild disband or factory reset notification triggering immediate logout |

---

## 4. Voice Stage, Audio & Media Subsystems

### WebRTC Mesh Voice & Video Architecture
- **P2P DTLS-SRTP Mesh, Opt-In Watching & Per-Viewer Adaptive Quality Hints**: Directly connects participants within a voice stage room via WebRTC data and media channels. Signaling (SDP offers, answers, ICE candidates, and `watch-prefs` per-peer opt-in subscriptions with optional `cameraQuality` / `screenQuality` tier hints) is routed through the WebSocket gateway (`VOICE_SIGNAL` → `VOICE_SIGNAL_RELAY`). Voice mic audio connects immediately on join, while `camera`, `screenVideo`, and `screenAudio` tracks are only attached and encoded for peers who have explicitly opted in to watch (single Spotlight or dynamic `1×1`–`3×3` Grid View), with concurrent active streams per room capped server-side (`maxConcurrentStreamsPerRoom`, default `6`, configurable `1–9`). Viewers automatically signal per-feed quality tiers (`high`, `medium`, `low`, `paused`) based on layout role, `Auto` / `Data Saver` / `Always Full` mode, browser `Save-Data` state, and tab/stage visibility (with immediate upgrades and debounced downgrades/pauses), and publishers apply asymmetric camera vs. screen-share `scaleResolutionDownBy`, `maxBitrate`, `maxFramerate`, `degradationPreference`, and `active: false` live via `RTCRtpSender.setParameters()` with zero SDP renegotiation while keeping `screenAudio` uninterrupted.
- **Web Audio API VAD**: Client-side `AudioContext` and `AnalyserNode` measure RMS audio energy, transmitting live `speaking: boolean` states without server processing overhead.
- **Microphone Preservation**: Audio capture pipelines are maintained uninterrupted during screen sharing transitions.
- **Audio Input & Multi-Device Output Routing**: `useAudioDevicesStore` enumerates input/output devices (listening to `devicechange` hot-plug events and syncing with Electron's `desktop-config.json`), `WebRTCVoiceController` live-swaps microphone tracks mid-call via `RTCRtpSender.replaceTrack()`, `MultiSinkAudioBus` routes Web Audio graphs directly via `AudioContext.setSinkId` for single outputs or fans out through `MediaStreamAudioDestinationNode` to synchronized `<audio>` sink elements for 2+ simultaneous outputs, and `useAudioOutputElement` binds HTML5 media elements with lazy same-origin multi-sink bridging.
- **Client-Side Camera Segmentation & Compositor Pipeline**: Uses a self-hosted MediaPipe `ImageSegmenter` (`selfie_segmenter_landscape.tflite`) and a WebGL2 two-pass separable Gaussian blur / virtual background compositor driven by a Web Worker tick timer (`CameraEffectProcessor`). Processed video frames replace the outbound `RTCRtpSender` camera track via `replaceTrack()` without SDP renegotiation. Supports configurable camera/screen-share resolution & FPS presets clamped by admin ceilings, live sender bitrate/framerate tuning, and optional automatic camera step-down while screen sharing.
- **Isolated Per-App Screen-Share Audio**: On Windows Desktop, `DesktopScreenShareController` spawns a lightweight zero-dependency Rust WASAPI Process Loopback helper (`guildly-audio-helper.exe`) using `ActivateAudioInterfaceAsync` (`VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK`) to capture strictly the shared window's process tree (with UWP `ApplicationFrameHost.exe` child resolution) or full-screen audio excluding Guildly's own process tree. Stereo 48 kHz float32 PCM chunks stream over Electron IPC into a Web Audio `AudioWorkletNode` ring buffer (`desktop-screen-audio.ts`) attached directly to the WebRTC `screenAudio` track. On Web browsers, `getDisplayMedia` requests `restrictOwnAudio: true`, `windowAudio: 'window'`, and `selfBrowserSurface: 'exclude'`.
- **Dynamic Guild Limits & Media Limits**: Admin-configurable upload, avatar/banner, soundboard, personal notification sound, chat message length, backup archive, and streaming ceilings are seeded from `.env` defaults, persisted in `UPLOAD_DIR/guild-limits.json`, enforced server-side across REST and WebSocket endpoints, and synchronized live to connected clients via `GUILD_UPDATE`.

### Collaborative Voice Whiteboard
- **Vector Strokes & Draggable Text**: Canvas interactions are captured as normalized coordinate vectors (`add_stroke`, `add_text`, `update_text`, `delete_text`) and broadcast to room participants via `VoiceWhiteboardManager`.
- **Background Layering**: Users can upload diagrams, wireframes, or game maps as canvas backgrounds.
- **Dynamic Pointers & History**: Synchronizes ephemeral cursor pointers for active users and maintains an in-memory undo/redo stroke stack.

### Sovereign Soundboard & FX Engine
- **Audio Asset Storage**: Custom clips are uploaded to `.data/uploads` with MIME validation, guild-configurable size/duration limits (`128 KB–10 MB`, `1–30s`), and metadata registered in the `SoundboardSound` table.
- **Spam Throttling**: The server enforces a 1-second per-user rate limit on soundboard triggers.
- **Audio Mix-In**: Client audio clips play through local Web Audio API nodes and mix directly into outgoing WebRTC audio streams with independent soundboard volume controls.
- **Personal Room Entry Sound Clips**: Members with `USE_SOUNDBOARD` can upload a single dedicated walk-up clip stored under `UPLOAD_DIR/entry-sounds` (`UserEntrySound` table) with magic-byte verification and admin-configurable limits (`maxEntrySoundKb`, `maxEntrySoundDurationSec`). On `VOICE_JOIN` into a new room, the gateway publishes `VOICE_ENTRY_SOUND_PLAY` prior to `VOICE_STATE_UPDATE` (subject to a 10-second per-user cooldown, shared 2-clip room concurrency cap, and host soundboard-disable state), replacing the default local join chime unless muted or opted out by the listener; moderators (`MODERATE_MEMBERS` / `MANAGE_SOUNDBOARD`) can clear a member's clip with an `ENTRY_SOUND_CLEAR` audit entry.

### Voice Music & Streaming Engine
- **Dual Source Support**: Supports local audio files (`.data/music` or `/music` mount) with embedded audio tag extraction (`audio-metadata.ts`) and faceted sorting/filtering (title, artist, album, genre, folder, duration), plus direct YouTube track or playlist streaming (`youtube-playlist.ts`).
- **Sovereign Custom Playlists**: Users can create personal or guild-shared playlists stored in PostgreSQL (`Playlist` and `PlaylistTrack` models). Features include duplicate track protection (by ID, filename, or URL), drag-and-drop reordering, shuffle playback, and saving active room queues into new playlists.
- **Safe Audio Defaults**: Music and soundboard players default to 20% volume to protect listener hearing.
- **Room Membership & Idle Cleanup**: `executeMusicCommand` and HTTP music resolution endpoints enforce active voice channel membership (including Administrators and Stage Hosts), while `VoiceMusicManager` and `Gateway` pause playback immediately on room emptiness (including channel switches) and clear the track, queue, and history after 60 seconds idle.

### OpenGraph Link Unfurling & Rich Media
- **SSRF Guarded Unfurler**: Asynchronously extracts OpenGraph, Twitter Card, and HTML meta tags from posted URLs using `ssrf-guard.ts` to prevent intranet exposure.
- **Inline GIF Embeds & Klipy Search**: Direct `.gif` links, `.gif` OpenGraph images, and `klipy.com/gifs/<slug>` URLs (via `KlipyService`, with slug cache warming on search/trending) resolve to `media.type = 'gif'` widgets carrying optional `mp4Url` and static `posterUrl` fields that render inline via `GifPlayer` (`gif-player.tsx`), automatically pausing on window blur, hidden tabs, off-screen scroll, and `prefers-reduced-motion`; an in-composer GIF picker (`gif-picker.tsx`) proxies trending and search queries through `/api/gifs/*`.
- **In-Chat Custom Players**: Video and audio attachments stream with HTTP `Range` (`206 Partial Content`) support and render using custom HTML5 player components with seek scrubbers, playback speed toggles, volume controls, and fullscreen options.

### Long-Term Semantic Memory Subsystem (`SemanticMemoryService`)
- **Pure PostgreSQL Storage**: Vector embeddings are stored natively as standard `double precision[]` (`Float[]`) in the `MessageEmbedding` and `CanvasEmbedding` tables, requiring zero external PostgreSQL extensions (`pgvector` not required) and allowing seamless coexistence with other databases sharing the PostgreSQL instance.
- **Batched Ollama Embeddings**: Generates 768-dimensional unit-normalized embeddings via Ollama (`nomic-embed-text`) using the `/api/embed` batch endpoint (`input: string[]`) for high-throughput non-blocking indexing.
- **In-Database PL/pgSQL Cosine Similarity**: An immutable, parallel-safe SQL function `public.guildly_cosine_similarity(a double precision[], b double precision[])` computes cosine distance directly inside PostgreSQL queries.
- **Permission & Privacy Guardrails**: Vector searches invoked via the `guild_memory` agent tool are strictly filtered by the invoking user's channel read permissions (`canViewChannel`) and the active bot's configured `indexedChannelIds`.

---

## 5. Unified Production Container Architecture

Guildly packages the entire production stack into a single, high-performance container running on port `3000`:

```text
[ Browser / Client ]
         │ (HTTP & WebSocket :3000)
         ▼
┌─────────────────────────────────────────────────────────────┐
│ Guildly Unified Container (start-unified.mjs)               │
│                                                             │
│   Front-Door Proxy Router (:3000)                           │
│   ├── /api/*, /health, /gateway (WS) ──▶ Fastify (:4000)   │
│   └── All other routes & static assets ──▶ Next.js (:3001)  │
│                                                             │
│   On Startup:                                               │
│   1. Apply PostgreSQL migrations (`prisma migrate deploy`)  │
│   2. Validate static assets in standalone directory         │
│   3. Spawn internal Fastify API on 127.0.0.1:4000           │
│   4. Spawn Next.js Standalone on 127.0.0.1:3001             │
│   5. Bind public front-door proxy on 0.0.0.0:3000           │
└─────────────────────────────────────────────────────────────┘
         │ (Database connection)
         ▼
[ PostgreSQL 16+ ]
```

- **Single Public Port**: Eliminates multi-port configuration hassles behind reverse proxies (Nginx Proxy Manager, Traefik, Caddy).
- **Wildcard Origin Support**: `ALLOWED_ORIGINS` supports wildcards (e.g. `*.mydomain.com,localhost:3000`) and LAN IP addresses.
- **Automated Schema Migrations**: On startup, `start-unified.mjs` executes `prisma migrate deploy` (with automatic baselining fallback for legacy pre-migration databases) to ensure database tables are always current.
