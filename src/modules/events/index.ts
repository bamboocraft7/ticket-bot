import {
  AttachmentBuilder,
  ChannelType,
  type ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { z } from 'zod';
import type { BotContext, BotModule, SlashCommand } from '../../core/types.js';
import { prisma } from '../../lib/prisma.js';
import { Colors, errorEmbed, successEmbed } from '../../lib/embeds.js';
import { memberHasRole } from '../../lib/permissions.js';
import { discordTimestamp, isValidTimezone, parseDateTime } from '../../lib/time.js';
import {
  createEvent, deleteEvent, processLifecycle, processReminders, scheduleRefresh, setRsvp, updateEvent, upcomingEvents,
  type EventsConfig,
} from './service.js';
import { buildEventEmbed, buildIcs } from './render.js';
import { RECURRENCE_LABEL, type Rsvp } from './logic.js';

const snowflake = z.string().regex(/^\d{17,20}$/);

export const eventsConfigSchema = z.object({
  defaultChannelId: snowflake.nullable().default(null),
  announceChannelId: snowflake.nullable().default(null),
  managerRoleId: snowflake.nullable().default(null),
  dmReminders: z.boolean().default(true),
  defaultReminders: z.array(z.number().int().min(1).max(10080)).max(5).default([60, 15]),
});

const RECURRENCE_CHOICES = Object.entries(RECURRENCE_LABEL).map(([value, name]) => ({ name, value }));

async function canManageEvents(i: ChatInputCommandInteraction, ctx: BotContext): Promise<boolean> {
  const cfg = await ctx.settings.config<EventsConfig>(i.guildId!, 'events');
  if (i.memberPermissions?.has(PermissionFlagsBits.ManageEvents)) return true;
  if (cfg.managerRoleId && memberHasRole(i.member, cfg.managerRoleId)) return true;
  await i.reply({ embeds: [errorEmbed('Du brauchst „Events verwalten“ oder die Event-Manager-Rolle.')], flags: MessageFlags.Ephemeral });
  return false;
}

async function resolveTimezone(i: ChatInputCommandInteraction, ctx: BotContext): Promise<string> {
  const opt = i.options.getString('zeitzone');
  if (opt && isValidTimezone(opt)) return opt;
  const user = await prisma.userSettings.findUnique({ where: { userId: i.user.id } });
  if (user?.timezone) return user.timezone;
  return ctx.settings.guildTimezone(i.guildId!);
}

function parseReminders(raw: string | null, fallback: number[]): number[] | null {
  if (!raw) return fallback;
  const nums = raw.split(/[,\s]+/).filter(Boolean).map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > 10080)) return null;
  return [...new Set(nums)].slice(0, 5);
}

const eventCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('event').setDescription('Events planen und verwalten')
    .addSubcommand((s) => s.setName('create').setDescription('Neues Event erstellen')
      .addStringOption((o) => o.setName('titel').setDescription('Titel').setRequired(true).setMaxLength(200))
      .addStringOption((o) => o.setName('start').setDescription('z. B. "24.12.2026 18:30" oder "morgen 20:00"').setRequired(true))
      .addStringOption((o) => o.setName('beschreibung').setDescription('Beschreibung').setMaxLength(3000))
      .addIntegerOption((o) => o.setName('dauer').setDescription('Dauer in Minuten').setMinValue(5).setMaxValue(10080))
      .addIntegerOption((o) => o.setName('max').setDescription('Maximale Teilnehmer').setMinValue(1).setMaxValue(1000))
      .addStringOption((o) => o.setName('wiederholung').setDescription('Wiederkehrend?').addChoices(...RECURRENCE_CHOICES))
      .addStringOption((o) => o.setName('wiederholung_bis').setDescription('Letzter Termin der Serie, z. B. 31.12.2026 23:59'))
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal für das Event').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle, die erwähnt wird'))
      .addStringOption((o) => o.setName('erinnerungen').setDescription('Minuten vorher, kommagetrennt (z. B. 1440,60,15)'))
      .addStringOption((o) => o.setName('bild').setDescription('Bild-URL (https)'))
      .addStringOption((o) => o.setName('zeitzone').setDescription('Zeitzone der Eingabe').setAutocomplete(true)))
    .addSubcommand((s) => s.setName('edit').setDescription('Event bearbeiten')
      .addStringOption((o) => o.setName('event').setDescription('Event').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('titel').setDescription('Neuer Titel').setMaxLength(200))
      .addStringOption((o) => o.setName('start').setDescription('Neue Startzeit'))
      .addStringOption((o) => o.setName('beschreibung').setDescription('Neue Beschreibung').setMaxLength(3000))
      .addIntegerOption((o) => o.setName('dauer').setDescription('Dauer in Minuten').setMinValue(5).setMaxValue(10080))
      .addIntegerOption((o) => o.setName('max').setDescription('Maximale Teilnehmer (0 = unbegrenzt)').setMinValue(0).setMaxValue(1000))
      .addStringOption((o) => o.setName('wiederholung').setDescription('Wiederholung').addChoices(...RECURRENCE_CHOICES))
      .addStringOption((o) => o.setName('erinnerungen').setDescription('Minuten vorher, kommagetrennt'))
      .addStringOption((o) => o.setName('zeitzone').setDescription('Zeitzone der Eingabe').setAutocomplete(true)))
    .addSubcommand((s) => s.setName('cancel').setDescription('Event absagen (bleibt sichtbar)')
      .addStringOption((o) => o.setName('event').setDescription('Event').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('delete').setDescription('Event löschen')
      .addStringOption((o) => o.setName('event').setDescription('Event').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Kommende Events'))
    .addSubcommand((s) => s.setName('info').setDescription('Teilnehmerliste eines Events')
      .addStringOption((o) => o.setName('event').setDescription('Event').setRequired(true).setAutocomplete(true)))
    .toJSON(),

  async autocomplete(i) {
    const focused = i.options.getFocused(true);
    if (focused.name === 'zeitzone') {
      const q = focused.value.toLowerCase();
      return i.respond(Intl.supportedValuesOf('timeZone').filter((z) => z.toLowerCase().includes(q)).slice(0, 25).map((z) => ({ name: z, value: z })));
    }
    const events = await prisma.event.findMany({
      where: { guildId: i.guildId!, title: { contains: focused.value, mode: 'insensitive' }, startsAt: { gte: new Date(Date.now() - 7 * 86400_000) } },
      orderBy: { startsAt: 'asc' }, take: 25,
    });
    await i.respond(events.map((e) => ({ name: `${e.title} – ${e.startsAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`.slice(0, 100), value: e.id })));
  },

  async execute(i, ctx) {
    const sub = i.options.getSubcommand();
    const guildId = i.guildId!;
    const cfg = await ctx.settings.config<EventsConfig>(guildId, 'events');

    if (sub === 'list') {
      const evs = await upcomingEvents(guildId, 15);
      const embed = new EmbedBuilder().setColor(Colors.brand).setTitle('📅 Kommende Events')
        .setDescription(evs.length ? evs.map((e) => {
          const link = e.messageId ? `https://discord.com/channels/${guildId}/${e.channelId}/${e.messageId}` : '';
          return `**[${e.title}](${link || 'https://discord.com'})** – ${discordTimestamp(e.startsAt, 'f')} (${discordTimestamp(e.startsAt, 'R')})\n👥 ${e._count.participants}${e.maxParticipants ? `/${e.maxParticipants}` : ''} • ${RECURRENCE_LABEL[e.recurrence]}`;
        }).join('\n\n') : 'Keine Events geplant.');
      return i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'info') {
      const ev = await prisma.event.findFirst({ where: { id: i.options.getString('event', true), guildId }, include: { participants: true } });
      if (!ev) return i.reply({ embeds: [errorEmbed('Event nicht gefunden.')], flags: MessageFlags.Ephemeral });
      return i.reply({ embeds: [buildEventEmbed(ev)], flags: MessageFlags.Ephemeral });
    }

    if (!(await canManageEvents(i, ctx))) return;

    if (sub === 'create') {
      const tz = await resolveTimezone(i, ctx);
      const start = parseDateTime(i.options.getString('start', true), tz);
      if (!start) return i.reply({ embeds: [errorEmbed('Startzeit nicht erkannt. Beispiel: `24.12.2026 18:30` oder `morgen 20:00`.')], flags: MessageFlags.Ephemeral });
      if (start.toMillis() < Date.now()) return i.reply({ embeds: [errorEmbed('Die Startzeit liegt in der Vergangenheit.')], flags: MessageFlags.Ephemeral });
      const reminders = parseReminders(i.options.getString('erinnerungen'), cfg.defaultReminders);
      if (!reminders) return i.reply({ embeds: [errorEmbed('Erinnerungen: Minuten zwischen 1 und 10080, kommagetrennt.')], flags: MessageFlags.Ephemeral });
      const untilRaw = i.options.getString('wiederholung_bis');
      const until = untilRaw ? parseDateTime(untilRaw, tz) : null;
      if (untilRaw && !until) return i.reply({ embeds: [errorEmbed('„wiederholung_bis“ nicht erkannt.')], flags: MessageFlags.Ephemeral });
      const image = i.options.getString('bild');
      if (image && !/^https:\/\/\S+$/.test(image)) return i.reply({ embeds: [errorEmbed('Bild-URL muss mit https:// beginnen.')], flags: MessageFlags.Ephemeral });
      const channelId = i.options.getChannel('kanal')?.id ?? cfg.defaultChannelId ?? i.channelId;
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const ev = await createEvent(ctx, {
        guildId, channelId, creatorId: i.user.id,
        title: i.options.getString('titel', true),
        description: i.options.getString('beschreibung') ?? '',
        startsAt: start.toJSDate(),
        durationMinutes: i.options.getInteger('dauer') ?? 60,
        timezone: tz,
        maxParticipants: i.options.getInteger('max'),
        recurrence: (i.options.getString('wiederholung') ?? 'NONE') as any,
        recurrenceEnd: until?.toJSDate() ?? null,
        remindMinutes: reminders,
        mentionRoleId: i.options.getRole('rolle')?.id ?? null,
        imageUrl: image,
      });
      return i.editReply({ embeds: [successEmbed(`Event **${ev.title}** erstellt in <#${channelId}> – ${discordTimestamp(ev.startsAt, 'F')}`)] });
    }

    const id = i.options.getString('event', true);
    if (sub === 'delete') {
      const ok = await deleteEvent(ctx, guildId, id);
      return i.reply({ embeds: [ok ? successEmbed('Event gelöscht.') : errorEmbed('Event nicht gefunden.')], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'cancel') {
      const ev = await updateEvent(ctx, guildId, id, { cancelled: true });
      return i.reply({ embeds: [ev ? successEmbed(`Event **${ev.title}** abgesagt.`) : errorEmbed('Event nicht gefunden.')], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'edit') {
      const data: Record<string, unknown> = {};
      const tz = await resolveTimezone(i, ctx);
      const title = i.options.getString('titel'); if (title) data.title = title;
      const desc = i.options.getString('beschreibung'); if (desc !== null) data.description = desc;
      const dur = i.options.getInteger('dauer'); if (dur !== null) data.durationMinutes = dur;
      const max = i.options.getInteger('max'); if (max !== null) data.maxParticipants = max === 0 ? null : max;
      const rec = i.options.getString('wiederholung'); if (rec) data.recurrence = rec;
      const startRaw = i.options.getString('start');
      if (startRaw) {
        const s = parseDateTime(startRaw, tz);
        if (!s) return i.reply({ embeds: [errorEmbed('Startzeit nicht erkannt.')], flags: MessageFlags.Ephemeral });
        data.startsAt = s.toJSDate(); data.closed = false; data.timezone = tz;
      }
      const remRaw = i.options.getString('erinnerungen');
      if (remRaw) {
        const r = parseReminders(remRaw, []);
        if (!r) return i.reply({ embeds: [errorEmbed('Ungültige Erinnerungen.')], flags: MessageFlags.Ephemeral });
        data.remindMinutes = r; data.remindersSent = [];
      }
      if (Object.keys(data).length === 0) return i.reply({ embeds: [errorEmbed('Keine Änderungen angegeben.')], flags: MessageFlags.Ephemeral });
      const ev = await updateEvent(ctx, guildId, id, data);
      return i.reply({ embeds: [ev ? successEmbed(`Event **${ev.title}** aktualisiert.`) : errorEmbed('Event nicht gefunden.')], flags: MessageFlags.Ephemeral });
    }
  },
};

const STATUS_TEXT: Record<Rsvp, string> = {
  GOING: '✅ Du bist dabei!',
  MAYBE: '❔ Als „vielleicht“ eingetragen.',
  DECLINED: '❌ Abgesagt.',
  WAITLIST: '🕒 Das Event ist voll – du stehst auf der Warteliste und rückst automatisch nach.',
};

export const eventsModule: BotModule<z.infer<typeof eventsConfigSchema>> = {
  name: 'events',
  displayName: 'Events',
  description: 'Events mit Zu-/Absagen, Teilnehmerlimit, Warteliste, Erinnerungen und Wiederholungen.',
  toggleable: true,
  defaultEnabled: true,
  configSchema: eventsConfigSchema,
  commands: [eventCmd],
  async handleComponent(i, ctx) {
    if (!i.isButton()) return;
    const [, action, eventId, status] = i.customId.split(':');
    const ev = await prisma.event.findFirst({ where: { id: eventId, guildId: i.guildId! } });
    if (!ev) return i.reply({ embeds: [errorEmbed('Dieses Event existiert nicht mehr.')], flags: MessageFlags.Ephemeral });
    if (action === 'ics') {
      const file = new AttachmentBuilder(Buffer.from(buildIcs(ev), 'utf8'), { name: 'event.ics' });
      return i.reply({ content: 'Importiere die Datei in deinen Kalender:', files: [file], flags: MessageFlags.Ephemeral });
    }
    if (action !== 'rsvp' || !['GOING', 'MAYBE', 'DECLINED'].includes(status!)) return;
    const res = await setRsvp(ev.id, i.user.id, status as Rsvp);
    if (res.status === null && !('removed' in res && res.removed)) {
      return i.reply({ embeds: [errorEmbed('Für dieses Event sind keine Anmeldungen mehr möglich.')], flags: MessageFlags.Ephemeral });
    }
    await i.reply({ content: res.status ? STATUS_TEXT[res.status] : '↩️ Deine Antwort wurde entfernt.', flags: MessageFlags.Ephemeral });
    for (const uid of res.promoted) {
      const u = await ctx.client.users.fetch(uid).catch(() => null);
      await u?.send(`🎉 Ein Platz ist frei geworden – du bist jetzt bei **${ev.title}** dabei!`).catch(() => {});
    }
    scheduleRefresh(ctx, ev.id, ev.guildId);
  },
  tasks: [
    { name: 'reminders', intervalMs: 30_000, run: processReminders },
    { name: 'lifecycle', intervalMs: 60_000, run: processLifecycle },
  ],
};
