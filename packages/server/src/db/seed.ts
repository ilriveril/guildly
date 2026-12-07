/**
 * Idempotent seed: creates the sovereign guild, built-in roles
 * (Admin / Member / AI Agent) and starter channels if they don't exist.
 * The server also does this automatically on boot.
 */
import { PrismaClient } from '@prisma/client';
import { loadConfig } from '../config';
import { MemoryPresence } from '../realtime/presence';
import { GuildService } from '../services/guild';

async function main() {
  const config = loadConfig();
  const prisma = new PrismaClient({ datasourceUrl: config.databaseUrl });
  try {
    const guildId = await new GuildService(prisma, config, new MemoryPresence()).ensureGuild();
    const [roles, channels] = await Promise.all([
      prisma.role.count({ where: { guildId } }),
      prisma.channel.count({ where: { guildId } }),
    ]);
    console.log(`✔ Guild ${guildId} ready (${roles} roles, ${channels} channels)`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
