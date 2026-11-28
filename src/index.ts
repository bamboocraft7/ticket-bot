import { loadConfig } from './config.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { buildBot } from './bot.js';
import { startApi } from './api/server.js';

/**
 * Einstiegspunkt: startet Discord-Bot und Dashboard-API im selben Prozess.
 * Die API greift direkt auf den Discord-Cache des Bots zu (Kanäle, Rollen, Live-Status).
 */
async function main() {
  const config = loadConfig();
  await prisma.$connect();
  logger.info('Datenbank verbunden');

  const bot = buildBot({ devGuildId: config.DEV_GUILD_ID || null });
  const api = await startApi(bot, config);
  await bot.client.login(config.DISCORD_TOKEN);

  const shutdown = async (signal: string) => {
    logger.info(`${signal} empfangen – fahre herunter …`);
    bot.scheduler.stop();
    api.close();
    await bot.client.destroy();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

// Letzte Verteidigungslinie: unbehandelte Fehler loggen, Prozess am Leben halten
process.on('unhandledRejection', (err) => logger.error({ err }, 'Unbehandelte Promise-Ablehnung'));
process.on('uncaughtException', (err) => logger.fatal({ err }, 'Unbehandelte Ausnahme'));

main().catch((err) => {
  logger.fatal({ err }, 'Start fehlgeschlagen');
  process.exit(1);
});
