import {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { z } from 'zod';
import type { BotModule, ModuleName, SlashCommand } from '../../core/types.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { Colors, errorEmbed, successEmbed } from '../../lib/embeds.js';
import { isValidTimezone } from '../../lib/time.js';
import { requirePerms } from '../../lib/permissions.js';
import { loadConfig } from '../../config.js';

const startedAt = Date.now();

const ping: SlashCommand = {
  data: new SlashCommandBuilder().setName('ping').setDescription('Zeigt Latenz und Status des Bots').toJSON(),
  async execute(i, ctx) {
    const up = Math.floor((Date.now() - startedAt) / 1000);
    await i.reply({
      embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('🏓 Pong')
        .addFields(
          { name: 'WebSocket', value: `${ctx.client.ws.ping} ms`, inline: true },
          { name: 'Uptime', value: `<t:${Math.floor(startedAt / 1000)}:R>`, inline: true },
          { name: 'Server', value: String(ctx.client.guilds.cache.size), inline: true },
        ).setFooter({ text: `Läuft seit ${up}s` })],
      flags: MessageFlags.Ephemeral,
    });
  },
};

const help: SlashCommand = {
  data: new SlashCommandBuilder().setName('help').setDescription('Übersicht aller Module und Befehle').toJSON(),
  async execute(i, ctx) {
    const embed = new EmbedBuilder().setColor(Colors.brand).setTitle('Voxel Bot – Hilfe')
      .setDescription(`Verwalte alles bequem im Dashboard: ${loadConfig().PUBLIC_URL}`);
    for (const mod of ctx.settings.listModules()) {
      const enabled = i.guildId ? await ctx.settings.isEnabled(i.guildId, mod.name) : true;
      const cmds = (mod.commands ?? []).map((c) => `\`/${c.data.name}\``).join(' ') || '—';
      embed.addFields({ name: `${enabled ? '🟢' : '🔴'} ${mod.displayName}`, value: `${mod.description}\n${cmds}` });
    }
    await i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};

const moduleCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('module').setDescription('Module aktivieren/deaktivieren')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('list').setDescription('Status aller Module'))
    .addSubcommand((s) => s.setName('enable').setDescription('Modul aktivieren')
      .addStringOption((o) => o.setName('modul').setDescription('Modul').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('disable').setDescription('Modul deaktivieren')
      .addStringOption((o) => o.setName('modul').setDescription('Modul').setRequired(true).setAutocomplete(true)))
    .toJSON(),
  async autocomplete(i, ctx) {
    const q = i.options.getFocused().toLowerCase();
    await i.respond(ctx.settings.listModules().filter((m) => m.toggleable && (m.name.includes(q) || m.displayName.toLowerCase().includes(q)))
      .map((m) => ({ name: m.displayName, value: m.name })).slice(0, 25));
  },
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const lines: string[] = [];
      for (const m of ctx.settings.listModules()) {
        const on = await ctx.settings.isEnabled(i.guildId!, m.name);
        lines.push(`${on ? '🟢' : '🔴'} **${m.displayName}** (\`${m.name}\`)${m.toggleable ? '' : ' – immer aktiv'}`);
      }
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('Module').setDescription(lines.join('\n'))], flags: MessageFlags.Ephemeral });
    }
    const name = i.options.getString('modul', true) as ModuleName;
    const def = ctx.settings.getModuleDef(name);
    if (!def || !def.toggleable) return i.reply({ embeds: [errorEmbed('Unbekanntes oder nicht schaltbares Modul.')], flags: MessageFlags.Ephemeral });
    const enabled = sub === 'enable';
    await ctx.settings.setEnabled(i.guildId!, name, enabled);
    ctx.bus.publish(i.guildId!, 'module:toggled', { module: name, enabled });
    return i.reply({ embeds: [successEmbed(`Modul **${def.displayName}** wurde ${enabled ? 'aktiviert' : 'deaktiviert'}.`)], flags: MessageFlags.Ephemeral });
  },
};

const settingsCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('settings').setDescription('Server-Einstellungen')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('timezone').setDescription('Standard-Zeitzone des Servers setzen')
      .addStringOption((o) => o.setName('zone').setDescription('IANA-Zeitzone, z. B. Europe/Berlin').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('dashboard').setDescription('Link zum Web-Dashboard'))
    .toJSON(),
  async autocomplete(i) {
    const q = i.options.getFocused().toLowerCase();
    const zones = Intl.supportedValuesOf('timeZone').filter((z) => z.toLowerCase().includes(q)).slice(0, 25);
    await i.respond(zones.map((z) => ({ name: z, value: z })));
  },
  async execute(i, ctx) {
    const sub = i.options.getSubcommand();
    if (sub === 'dashboard') {
      return i.reply({ content: `🔗 ${loadConfig().PUBLIC_URL}/#/guild/${i.guildId}`, flags: MessageFlags.Ephemeral });
    }
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    const zone = i.options.getString('zone', true);
    if (!isValidTimezone(zone)) return i.reply({ embeds: [errorEmbed('Ungültige Zeitzone.')], flags: MessageFlags.Ephemeral });
    await ensureGuild(i.guildId!, i.guild?.name);
    await prisma.guild.update({ where: { id: i.guildId! }, data: { timezone: zone } });
    ctx.settings.invalidateGuild(i.guildId!);
    return i.reply({ embeds: [successEmbed(`Server-Zeitzone ist jetzt **${zone}**.`)], flags: MessageFlags.Ephemeral });
  },
};

const myTimezone: SlashCommand = {
  data: new SlashCommandBuilder().setName('zeitzone').setDescription('Deine persönliche Zeitzone für Event-Eingaben')
    .addStringOption((o) => o.setName('zone').setDescription('IANA-Zeitzone, z. B. America/New_York').setRequired(true).setAutocomplete(true))
    .toJSON(),
  autocomplete: settingsCmd.autocomplete,
  async execute(i) {
    const zone = i.options.getString('zone', true);
    if (!isValidTimezone(zone)) return i.reply({ embeds: [errorEmbed('Ungültige Zeitzone.')], flags: MessageFlags.Ephemeral });
    await prisma.userSettings.upsert({ where: { userId: i.user.id }, create: { userId: i.user.id, timezone: zone }, update: { timezone: zone } });
    return i.reply({ embeds: [successEmbed(`Deine Zeitzone ist jetzt **${zone}**.`)], flags: MessageFlags.Ephemeral });
  },
};

export const coreModule: BotModule<Record<string, never>> = {
  name: 'core',
  displayName: 'Kern',
  description: 'Grundfunktionen, Hilfe, Modulverwaltung und Zeitzonen.',
  toggleable: false,
  defaultEnabled: true,
  configSchema: z.object({}).strip() as any,
  commands: [ping, help, moduleCmd, settingsCmd, myTimezone],
  events: {
    async guildCreate(ctx, guild) {
      await ensureGuild(guild.id, guild.name);
      ctx.bus.publish(null, 'bot:guilds', { count: ctx.client.guilds.cache.size });
    },
    async guildDelete(ctx, guild) {
      await prisma.guild.updateMany({ where: { id: guild.id }, data: { leftAt: new Date() } });
      ctx.bus.publish(null, 'bot:guilds', { count: ctx.client.guilds.cache.size });
    },
  },
  async onReady(ctx) {
    for (const g of ctx.client.guilds.cache.values()) await ensureGuild(g.id, g.name);
  },
};
