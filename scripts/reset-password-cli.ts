import { PrismaClient } from '@prisma/client';
import { loadConfig } from '../packages/server/src/config';
import { randomToken, sha256 } from '../packages/server/src/auth/crypto';
import { recordAuditLog } from '../packages/server/src/services/audit';

function printUsage() {
  console.log(`
Guildly Password Recovery CLI

Usage:
  npm run reset-password -- <username> [options]
  npm run reset-password -- --list

Options:
  --clear-totp           Also disable 2FA (TOTP) when the reset link is used
  --ttl-minutes=<N>      Link lifetime in minutes (5–1440, default: 30)
  --url=<baseUrl>        Override PUBLIC_URL when formatting the reset link
  --list                 List all human accounts on this instance
  --help, -h             Show this help message

Examples:
  npm run reset-password -- owner
  npm run reset-password -- owner --clear-totp --ttl-minutes=60
  npm run reset-password -- alice --url=https://guild.example.com
`);
}

function getFlagValue(args: string[], prefix: string): string | undefined {
  const inline = args.find((a) => a.startsWith(`${prefix}=`));
  if (inline) return inline.slice(prefix.length + 1);
  const idx = args.indexOf(prefix);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) {
    return args[idx + 1];
  }
  return undefined;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  const config = loadConfig();
  const prisma = new PrismaClient({ datasourceUrl: config.databaseUrl });

  try {
    if (args.includes('--list')) {
      const users = await prisma.user.findMany({
        where: { isBot: false },
        select: {
          username: true,
          displayName: true,
          isInstanceAdmin: true,
          totpEnabled: true,
          createdAt: true,
        },
        orderBy: [{ isInstanceAdmin: 'desc' }, { createdAt: 'asc' }],
      });

      if (users.length === 0) {
        console.log('No human accounts exist on this instance yet.');
        return;
      }

      console.log('\nHuman accounts on this instance:\n');
      for (const u of users) {
        const badges = [
          u.isInstanceAdmin ? 'Owner' : null,
          u.totpEnabled ? '2FA enabled' : null,
        ].filter(Boolean);
        const suffix = badges.length > 0 ? ` [${badges.join(', ')}]` : '';
        console.log(`  @${u.username} (${u.displayName})${suffix}`);
      }
      console.log('');
      return;
    }

    const ttlRaw = getFlagValue(args, '--ttl-minutes');
    let ttlMinutes = 30;
    if (ttlRaw !== undefined) {
      const parsed = Number(ttlRaw);
      if (!Number.isInteger(parsed) || parsed < 5 || parsed > 24 * 60) {
        console.error('Error: --ttl-minutes must be an integer between 5 and 1440.');
        process.exit(1);
      }
      ttlMinutes = parsed;
    }

    const urlOverride = getFlagValue(args, '--url');
    const clearTotp = args.includes('--clear-totp');

    // First positional arg that is not a flag or a flag value
    const consumedValues = new Set<string>();
    for (const prefix of ['--ttl-minutes', '--url']) {
      const idx = args.indexOf(prefix);
      if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) {
        consumedValues.add(args[idx + 1]);
      }
    }
    const rawUsername = args.find((a) => !a.startsWith('-') && !consumedValues.has(a));
    if (!rawUsername) {
      console.error('Error: Please provide a username (or use --list to view accounts).');
      printUsage();
      process.exit(1);
    }

    const username = rawUsername.replace(/^@/, '').trim().toLowerCase();
    const user = await prisma.user.findUnique({
      where: { username },
      select: {
        id: true,
        username: true,
        displayName: true,
        isBot: true,
        isInstanceAdmin: true,
        totpEnabled: true,
      },
    });

    if (!user) {
      console.error(`Error: Account "@${username}" was not found. Run with --list to see available accounts.`);
      process.exit(1);
    }
    if (user.isBot) {
      console.error(`Error: "@${username}" is an AI agent account and does not have a user password.`);
      process.exit(1);
    }

    const rawToken = randomToken(32);
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
    const effectiveClearTotp = Boolean(clearTotp && user.totpEnabled);

    await prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.deleteMany({
        where: { userId: user.id, usedAt: null },
      });
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          createdById: null,
          tokenHash,
          clearTotp: effectiveClearTotp,
          expiresAt,
        },
      });
    });

    const guild = await prisma.guild.findFirst({ select: { id: true } });
    if (guild) {
      await recordAuditLog(prisma, {
        guildId: guild.id,
        actorId: user.id,
        action: 'CLI_PASSWORD_RESET_LINK_CREATE',
        target: `@${user.username}`,
        details: {
          userId: user.id,
          expiresInMinutes: ttlMinutes,
          expiresAt: expiresAt.toISOString(),
          clearTotp: effectiveClearTotp,
        },
      });
    }

    const baseUrl = (urlOverride || config.publicUrl || 'http://localhost:3000').replace(/\/$/, '');
    const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

    console.log('\nOne-time password reset link generated:\n');
    console.log(`  Account:    @${user.username} (${user.displayName})${user.isInstanceAdmin ? ' [Owner]' : ''}`);
    console.log(`  Expires:    ${expiresAt.toLocaleString()} (${ttlMinutes} minutes)`);
    console.log(`  Clear 2FA:  ${effectiveClearTotp ? 'Yes (TOTP 2FA will be disabled upon reset)' : 'No'}`);
    console.log(`\n  ${resetUrl}\n`);
    console.log('This link is single-use and cannot be retrieved again. Completing the reset revokes all active sessions.\n');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('\nPassword recovery CLI failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
