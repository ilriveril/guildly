import { loadConfig } from './config';
import { buildApp } from './app';

async function main() {
  const config = loadConfig();
  const { app, ctx } = await buildApp(config);

  if (!process.env.GUILDLY_SECRET) {
    app.log.warn('GUILDLY_SECRET is not set — using an insecure development secret.');
  }

  // Housekeeping: purge expired sessions hourly.
  const purge = setInterval(() => {
    ctx.sessions.purgeExpired().catch((err) => app.log.warn({ err }, 'session purge failed'));
  }, 60 * 60 * 1000);
  purge.unref();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    clearInterval(purge);
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
  app.log.info(`Guildly gateway ready (bus: ${ctx.bus.kind}) on ${config.host}:${config.port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
