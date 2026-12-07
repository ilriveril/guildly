import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Permissions, updateKlipyConfigSchema } from '@guildly/shared';
import type { AppContext } from '../../context';
import { recordAuditLog } from '../../services/audit';
import { getPreviewCache } from '../../services/unfurler';
import { HttpError, makeAuthGuards, parse } from '../auth';

const gifQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(20).optional(),
  perPage: z.coerce.number().int().min(1).max(50).optional(),
});

export async function gifRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth, requirePermission } = makeAuthGuards(ctx);

  /** Returns whether Klipy GIF search & unfurling is configured for this guild. */
  app.get('/api/gifs/status', { preHandler: requireAuth }, async () => {
    const status = await ctx.klipy.getStatus();
    return { status };
  });

  /** Saves or clears the guild's encrypted Klipy API key. */
  app.patch(
    '/api/gifs/config',
    { preHandler: requirePermission(Permissions.MANAGE_GUILD) },
    async (req) => {
      const input = parse(updateKlipyConfigSchema, req.body);
      const guildId = await ctx.guild.ensureGuild();
      const status = await ctx.klipy.setGuildApiKey(input.apiKey);
      // Clear negative-cached klipy.com unfurl entries so newly configured keys take effect immediately.
      getPreviewCache().clear();

      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'GUILD_UPDATE',
        target: 'Klipy GIF Integration',
        details: { configured: status.configured, source: status.source },
        ipAddress: req.ip,
      });

      return { status };
    },
  );

  /** Fetches trending GIFs from Klipy. */
  app.get('/api/gifs/trending', { preHandler: requireAuth }, async (req) => {
    const query = parse(gifQuerySchema, req.query ?? {});
    try {
      return await ctx.klipy.trending({
        page: query.page,
        perPage: query.perPage,
        customerId: req.auth!.user.id,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'KLIPY_NOT_CONFIGURED') {
        throw new HttpError(503, 'Klipy API key is not configured yet.', { code: 'KLIPY_NOT_CONFIGURED' });
      }
      if (msg === 'KLIPY_INVALID_KEY') {
        throw new HttpError(502, 'Klipy rejected the configured API key.', { code: 'KLIPY_INVALID_KEY' });
      }
      throw new HttpError(502, 'Failed to fetch trending GIFs from Klipy.');
    }
  });

  /** Searches GIFs on Klipy. */
  app.get('/api/gifs/search', { preHandler: requireAuth }, async (req) => {
    const query = parse(gifQuerySchema, req.query ?? {});
    try {
      return await ctx.klipy.search(query.q ?? '', {
        page: query.page,
        perPage: query.perPage,
        customerId: req.auth!.user.id,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'KLIPY_NOT_CONFIGURED') {
        throw new HttpError(503, 'Klipy API key is not configured yet.', { code: 'KLIPY_NOT_CONFIGURED' });
      }
      if (msg === 'KLIPY_INVALID_KEY') {
        throw new HttpError(502, 'Klipy rejected the configured API key.', { code: 'KLIPY_INVALID_KEY' });
      }
      throw new HttpError(502, 'Failed to search GIFs on Klipy.');
    }
  });
}
