# Contributing to Guildly

Thank you for contributing to **Guildly**! The codebase is built with modular TypeScript registries so you can add new **Interactive Chat Widgets**, **AI Agent Tools**, **Help Menu Sections**, **64-bit Permission Flags**, and **Voice Stage Capabilities** with minimal boilerplate.

---

## Quickstart (Zero-Docker Local Development)

Guildly includes an embedded PostgreSQL runner and unified dev launcher so you can run the entire stack locally with **Node.js >= 22** and **npm**:

```bash
# 1. Install workspace dependencies
npm install

# 2. Start the unified development stack (PostgreSQL + Fastify + Next.js)
npm run dev
```

The unified dev launcher (`scripts/dev.mjs`) automatically:
1. Spawns embedded PostgreSQL on port `5433` (storing state in `.data/postgres`)
2. Synchronizes the Prisma schema (`prisma db push`)
3. Starts the Fastify API & WebSocket Gateway on port `4000`
4. Starts the Next.js Web Client on port `3000`

### Granular Process Control

If you prefer to run services in separate terminal sessions:

```bash
# 1. Start the embedded PostgreSQL database (port 5433)
npm run dev:db

# 2. Push Prisma schema & seed
npx prisma db push --schema packages/server/prisma/schema.prisma

# 3. Start Fastify API/WebSocket Gateway (port 4000)
npm run dev:server

# 4. Start Next.js Web Client (port 3000)
npm run dev:client
```

### Verification Commands

```bash
npm run typecheck   # Type-check @guildly/shared, @guildly/server, and @guildly/client
npm run lint        # Run ESLint across packages
npm test            # Run Vitest test suites
```

---

## Recipe 1: Adding a New AI Agent Tool

AI Agent tools provide LLM bots (`@guildly-ai` or custom bots) with structured server context or actions when generating answers.

### Step 1: Create `packages/server/src/extensions/ai-tools/server-time.tool.ts`
```ts
import type { AiToolDefinition } from './registry';

export const serverTimeTool: AiToolDefinition = {
  name: 'server_time',
  label: 'Server Clock',
  description: 'Provides the current UTC and local server time to the AI assistant.',
  async execute() {
    return `Current Server UTC Time: ${new Date().toISOString()}`;
  },
};
```

### Step 2: Register it in `packages/server/src/extensions/ai-tools/index.ts`
```ts
import { serverTimeTool } from './server-time.tool';

export const aiToolRegistry = new AiToolRegistry()
  // ...existing tools
  .register(serverTimeTool);
```
It will automatically appear as an active capability toggle in the **AI Bot Studio** modal!

---

## Recipe 2: Adding a New Interactive Chat Widget

Interactive widgets live inside `Message.metadata.widgets` and update in real time across all connected clients.

### Step 1: Define the Payload Contract
Add the payload definition in `packages/shared/src/extensions.ts` and include it in the `MessageWidget` union:

```ts
export interface ExampleWidgetPayload {
  id: string;
  type: 'example';
  title: string;
  counter: number;
}
```

### Step 2: (Optional) Register a Server Action Handler
If the widget allows user interactions (e.g. clicking a button), create `packages/server/src/extensions/widgets/example.widget.ts` implementing `WidgetActionHandler`:

```ts
import type { WidgetActionHandler } from './registry';
import type { ExampleWidgetPayload } from '@guildly/shared';

export const exampleWidgetHandler: WidgetActionHandler<ExampleWidgetPayload> = {
  type: 'example',
  handleAction({ widget, action }) {
    if (action === 'increment') {
      return { ...widget, counter: widget.counter + 1 };
    }
    return widget;
  },
};
```
Register it in `packages/server/src/extensions/widgets/index.ts`.

### Step 3: Add the React Component
Create a renderer in `packages/client/src/components/widgets/widget-registry.tsx` and register its key in `WIDGET_RENDERERS`:

```tsx
function ExampleWidget({ messageId, widget }: WidgetRendererProps<ExampleWidgetPayload>) {
  return (
    <div className="rounded-xl border border-indigo-500/30 bg-[#0d1018] p-3">
      <h4>{widget.title}</h4>
      <p>Count: {widget.counter}</p>
    </div>
  );
}

// Add to WIDGET_RENDERERS map
export const WIDGET_RENDERERS = {
  // ...
  example: ExampleWidget,
};
```

---

## Recipe 3: Adding a New 64-Bit Permission Flag

Permissions are managed as a 64-bit BigInt bitfield in `packages/shared/src/permissions.ts`.

### Current Permission Flags
1. `ADMINISTRATOR` (`1n << 0n`)
2. `MANAGE_GUILD` (`1n << 1n`)
3. `MANAGE_CHANNELS` (`1n << 2n`)
4. `MANAGE_ROLES` (`1n << 3n`)
5. `VIEW_CHANNEL` (`1n << 4n`)
6. `SEND_MESSAGES` (`1n << 5n`)
7. `ATTACH_FILES` (`1n << 7n`)
8. `INTERACT_WIDGETS` (`1n << 8n`)
9. `TRIGGER_AI_BOTS` (`1n << 9n`)
10. `MANAGE_WEBHOOKS` (`1n << 10n`)
11. `CREATE_INVITES` (`1n << 11n`)
12. `MANAGE_MESSAGES` (`1n << 12n`)
13. `MANAGE_BOTS` (`1n << 13n`)
14. `CONNECT_VOICE` (`1n << 14n`)
15. `SPEAK_VOICE` (`1n << 15n`)
16. `STREAM_VIDEO` (`1n << 16n`)
17. `MANAGE_VOICE_MUSIC` (`1n << 18n`)
18. `MODERATE_MEMBERS` (`1n << 19n`)
19. `USE_SOUNDBOARD` (`1n << 21n`)
20. `MANAGE_SOUNDBOARD` (`1n << 22n`)
21. `MANAGE_CANVAS` (`1n << 23n`)

### Adding a New Flag:
1. Allocate the next available bit (`1n << 24n`) in `Permissions` in `packages/shared/src/permissions.ts`.
2. Add a descriptor entry to `PERMISSION_DESCRIPTORS` with a human-readable title and description.
3. The new permission automatically renders in the **Role Manager Modal** permission list.
4. Enforce it on any backend Fastify route using `requirePermission(Permissions.YOUR_FLAG)`.

---

## Recipe 4: Adding Voice Stage & Audio Enhancements

Guildly's voice and audio capabilities connect WebRTC stages with Web Audio API sound engines:

- **Soundboard Clips**: Managed in `packages/client/src/stores/soundboard-store.ts` and triggered over the gateway via `VOICE_SOUNDBOARD_PLAY`. Incoming triggers are broadcast through `VoiceSoundboardManager` and rendered locally via `SoundboardAudio` with Web Audio API audio synthesis.
- **Voice Music**: Managed in `packages/client/src/stores/voice-music-store.ts` and `packages/server/src/realtime/music.ts`. Custom playlists are stored in PostgreSQL (`Playlist`, `PlaylistTrack`) with duplicate prevention and drag-and-drop ordering.
- **Collaborative Whiteboard**: Synchronized by `packages/server/src/realtime/whiteboard.ts` handling stroke, text, background, and pointer frames across active stage participants.
- **Atmospheric Theming**: Configured in `packages/client/src/stores/appearance-store.ts` using CSS variable tokens defined in `packages/client/src/app/globals.css`.

---

## Recipe 5: Working with the Disaster Recovery & Backup Subsystem

Guildly's sovereign disaster recovery engine (`packages/server/src/services/backup/`) packages PostgreSQL data and media vaults into portable, encrypted `.guildly.tar.gz` archives:

- **Adding Models to Snapshots**: When adding a new model to `packages/server/prisma/schema.prisma`, update `dumpDatabase()` in `snapshot-engine.ts` and the transactional restore loop in `restore-engine.ts` (respecting foreign key dependency ordering).
- **Secret Re-Keying**: Any fields encrypted with `GUILDLY_SECRET` (such as `User.totpSecret` or `BotConfig.apiKeyEncrypted`) should be handled in `rekeySecrets()` in `restore-engine.ts` so they are seamlessly re-wrapped on destination servers.
- **Testing Disaster Recovery**:
  ```bash
  # Run unit and crypto tests for the backup engine
  npx vitest run packages/server/src/services/backup/backup.test.ts

  # Test offline CLI backup generation
  npm run backup -- --instance-secret

  # Test offline disaster recovery restoration
  npm run restore -- path/to/archive.guildly.tar.gz --confirm
  ```

