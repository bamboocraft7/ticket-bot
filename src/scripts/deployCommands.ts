/**
 * Registriert die Slash-Commands manuell (ohne den Bot zu starten).
 *   npm run commands:deploy            → global
 *   DEV_GUILD_ID=123 npm run commands:deploy → nur in diesem Server
 */
import { REST, Routes } from 'discord.js';
import 'dotenv/config';
import { ALL_MODULES } from '../bot.js';

const token = process.env.DISCORD_TOKEN;
const appId = process.env.DISCORD_CLIENT_ID;
if (!token || !appId) throw new Error('DISCORD_TOKEN und DISCORD_CLIENT_ID werden benötigt');
const body = ALL_MODULES.flatMap((m) => m.commands ?? []).map((c) => c.data);
const rest = new REST().setToken(token);
const guild = process.env.DEV_GUILD_ID;
await rest.put(guild ? Routes.applicationGuildCommands(appId, guild) : Routes.applicationCommands(appId), { body });
console.log(`${body.length} Commands ${guild ? `im Server ${guild}` : 'global'} registriert.`);
