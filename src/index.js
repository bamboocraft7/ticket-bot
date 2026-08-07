const startWeb = require('./web/server');
const startBot = require('./bot');
const config = require('./config');

async function main() {
  if (!config.token) throw new Error('DISCORD_TOKEN ist nicht gesetzt (siehe .env.example)');
  if (!config.guildId) throw new Error('DISCORD_GUILD_ID ist nicht gesetzt (siehe .env.example)');

  const { io } = startWeb();
  await startBot(io);
}

main().catch((err) => {
  console.error('Start fehlgeschlagen:', err.message);
  process.exitCode = 1;
});
