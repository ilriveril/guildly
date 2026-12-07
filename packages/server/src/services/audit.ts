import type { Prisma, PrismaClient } from '@prisma/client';
import type { AuditLogDTO } from '@guildly/shared';

export interface RecordAuditInput {
  guildId: string;
  actorId: string;
  action: string;
  target: string;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
}

/**
 * Writes an administrative or security event to the tamper-evident AuditLog table.
 */
export async function recordAuditLog(
  prisma: PrismaClient,
  input: RecordAuditInput,
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        guildId: input.guildId,
        actorId: input.actorId,
        action: input.action,
        target: input.target,
        details: (input.details ?? {}) as Prisma.InputJsonValue,
        ipAddress: input.ipAddress ?? null,
      },
    });
  } catch {
    // Non-blocking audit write
  }
}

export async function listAuditLogs(
  prisma: PrismaClient,
  guildId: string,
  limit = 100,
): Promise<AuditLogDTO[]> {
  const rows = await prisma.auditLog.findMany({
    where: { guildId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: {
      actor: {
        select: {
          id: true,
          username: true,
          displayName: true,
        },
      },
    },
  });

  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    target: r.target,
    details:
      r.details && typeof r.details === 'object' && !Array.isArray(r.details)
        ? (r.details as Record<string, unknown>)
        : {},
    ipAddress: r.ipAddress,
    actor: r.actor,
    createdAt: r.createdAt.toISOString(),
  }));
}
