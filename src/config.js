require('dotenv').config();

const PLACEHOLDERS = /^(deine|dein|ein|aeusserst).*$/i;

function clean(value) {
  if (!value) return '';
  if (PLACEHOLDERS.test(value.trim())) return '';
  return value.trim();
}

module.exports = {
  token: clean(process.env.DISCORD_TOKEN),
  clientId: clean(process.env.DISCORD_CLIENT_ID),
  guildId: clean(process.env.DISCORD_GUILD_ID),
  supportRoleId: clean(process.env.SUPPORT_ROLE_ID),
  ticketCategoryId: clean(process.env.TICKET_CATEGORY_ID),
  logChannelId: clean(process.env.LOG_CHANNEL_ID),
  dashboardPassword: clean(process.env.DASHBOARD_PASSWORD) || 'admin',
  sessionSecret: process.env.SESSION_SECRET || process.env.DASHBOARD_PASSWORD || 'ticket-secret',
  port: Number(process.env.PORT) || 3000,
  dataDir: process.env.DATA_DIR || './data',
};
