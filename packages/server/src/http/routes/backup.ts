import { readFile } from 'node:fs/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  createBackupSchema,
  restoreBackupSchema,
  restoreLocalBackupSchema,
  updateBackupScheduleSchema,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import {
  HttpError,
  contentDisposition,
  makeAuthGuards,
  parse,
  safeRestoreErrorMessage,
} from '../auth';

const restoreUploadSchema = z.object({
  filename: z.string().optional(),
  dataBase64: z.string().min(1, 'Archive payload is required'),
  passphrase: z.string().optional(),
  confirmPhrase: z.string().trim().min(1),
});

export async function backupRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  /**
   * Middleware guard: only instance admins (isInstanceAdmin: true) can access backup/restore.
   */
  const requireInstanceOwner = async (req: FastifyRequest, reply: FastifyReply) => {
    await requireAuth(req, reply);
    if (!req.auth?.user.isInstanceAdmin) {
      throw new HttpError(403, 'Only the instance owner can manage backups and disaster recovery.');
    }
  };

  /**
   * Lists all local backups and returns the current rolling snapshot schedule.
   */
  app.get('/api/admin/backups', { preHandler: requireInstanceOwner }, async () => {
    const [backups, schedule] = await Promise.all([
      ctx.backup.listBackups(),
      ctx.backup.getScheduleConfig(),
    ]);
    return { backups, schedule };
  });

  /**
   * Creates an on-demand backup.
   * If query ?download=1 is set, immediately streams the archive to the browser.
   */
  app.post(
    '/api/admin/backups/export',
    { preHandler: requireInstanceOwner },
    async (req, reply) => {
      const input = parse(createBackupSchema, req.body);
      const query = parse(
        z.object({ download: z.enum(['1', '0', 'true', 'false']).optional() }),
        req.query,
      );

      const result = await ctx.backup.createBackup({
        encryptionMode: input.encryptionMode,
        passphrase: input.passphrase,
        includeAttachments: input.includeAttachments,
        label: input.label,
      });

      if (query.download === '1' || query.download === 'true') {
        reply.header('Content-Type', 'application/gzip');
        reply.header('Content-Disposition', contentDisposition('attachment', result.filename));
        reply.header('Content-Length', result.buffer.length);
        return reply.send(result.buffer);
      }

      return {
        filename: result.filename,
        manifest: result.manifest,
        sizeBytes: result.buffer.length,
      };
    },
  );

  /**
   * Downloads an existing local backup file.
   */
  app.get(
    '/api/admin/backups/:filename',
    { preHandler: requireInstanceOwner },
    async (req, reply) => {
      const { filename } = parse(z.object({ filename: z.string() }), req.params);
      const filePath = ctx.backup.getBackupFilePath(filename);
      const buffer = await readFile(filePath);

      reply.header('Content-Type', 'application/gzip');
      reply.header('Content-Disposition', contentDisposition('attachment', filename));
      reply.header('Content-Length', buffer.length);
      return reply.send(buffer);
    },
  );

  /**
   * Deletes a local backup file from the backups directory.
   */
  app.delete(
    '/api/admin/backups/:filename',
    { preHandler: requireInstanceOwner },
    async (req) => {
      const { filename } = parse(z.object({ filename: z.string() }), req.params);
      await ctx.backup.deleteBackup(filename);
      return { success: true };
    },
  );

  /**
   * Restores an instance directly from an existing local backup snapshot.
   */
  app.post(
    '/api/admin/backups/restore-local',
    { preHandler: requireInstanceOwner },
    async (req) => {
      const input = parse(restoreLocalBackupSchema, req.body);
      try {
        const result = await ctx.backup.restoreFromLocalFile(
          input.filename,
          input.passphrase,
          input.confirmPhrase,
          {
            id: req.auth!.user.id,
            username: req.auth!.user.username,
            ip: req.ip,
          },
        );
        return { success: true, result };
      } catch (err: unknown) {
        req.log.error({ err }, 'Local backup restoration failed');
        throw new HttpError(400, safeRestoreErrorMessage(err, 'Local restoration failed.'));
      }
    },
  );

  /**
   * Uploads an archive file from client browser and executes disaster recovery restoration.
   */
  app.post(
    '/api/admin/backups/restore-upload',
    {
      preHandler: requireInstanceOwner,
      bodyLimit: 700 * 1024 * 1024, // accommodates up to 500 MB binary in base64 JSON
    },
    async (req) => {
      const input = parse(restoreUploadSchema, req.body);
      let buffer: Buffer;
      try {
        buffer = Buffer.from(input.dataBase64, 'base64');
      } catch {
        throw new HttpError(400, 'Invalid archive file encoding.');
      }

      const limits = await ctx.guild.getLimits();
      if (buffer.byteLength > limits.maxBackupUploadMb * 1024 * 1024) {
        throw new HttpError(
          413,
          `Backup archive exceeds the ${limits.maxBackupUploadMb} MB upload limit.`,
        );
      }

      try {
        const result = await ctx.backup.restoreFromBuffer(
          buffer,
          input.passphrase,
          input.confirmPhrase,
          {
            id: req.auth!.user.id,
            username: req.auth!.user.username,
            ip: req.ip,
          },
        );

        return { success: true, result };
      } catch (err: unknown) {
        req.log.error({ err }, 'Uploaded backup restoration failed');
        throw new HttpError(400, safeRestoreErrorMessage(err, 'Restoration failed.'));
      }
    },
  );

  /**
   * Updates the rolling automated snapshot schedule.
   */
  app.patch(
    '/api/admin/backups/schedule',
    { preHandler: requireInstanceOwner },
    async (req) => {
      const patch = parse(updateBackupScheduleSchema, req.body);
      const updated = await ctx.backup.updateScheduleConfig(patch);
      return { schedule: updated };
    },
  );
}
