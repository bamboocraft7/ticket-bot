import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import type { Event, EventParticipant } from '@prisma/client';
import { clip } from '../../lib/embeds.js';
import { discordTimestamp } from '../../lib/time.js';
import { RECURRENCE_LABEL } from './logic.js';

type EventWithParticipants = Event & { participants: EventParticipant[] };

function list(ids: string[], max = 30): string {
  if (ids.length === 0) return '—';
  const shown = ids.slice(0, max).map((id) => `<@${id}>`).join('\n');
  return ids.length > max ? `${shown}\n… und ${ids.length - max} weitere` : shown;
}

export function buildEventEmbed(ev: EventWithParticipants) {
  const by = (s: string) => ev.participants.filter((p) => p.status === s).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((p) => p.userId);
  const going = by('GOING');
  const maybe = by('MAYBE');
  const declined = by('DECLINED');
  const wait = by('WAITLIST');
  const end = new Date(ev.startsAt.getTime() + ev.durationMinutes * 60_000);
  const status = ev.cancelled ? '🚫 **Abgesagt**' : ev.closed ? '🔒 Beendet' : `⏳ Beginnt ${discordTimestamp(ev.startsAt, 'R')}`;

  const embed = new EmbedBuilder()
    .setColor(ev.cancelled ? 0x6b7280 : ev.color)
    .setTitle(clip(`📅 ${ev.title}`, 256))
    .setDescription(clip(`${ev.description || ''}\n\n${status}`.trim(), 4000))
    .addFields(
      { name: 'Zeit', value: `${discordTimestamp(ev.startsAt, 'F')}\nbis ${discordTimestamp(end, 't')}`, inline: true },
      { name: 'Wiederholung', value: RECURRENCE_LABEL[ev.recurrence], inline: true },
      { name: 'Plätze', value: ev.maxParticipants ? `${going.length}/${ev.maxParticipants}` : `${going.length} (unbegrenzt)`, inline: true },
      { name: `✅ Zusagen (${going.length})`, value: clip(list(going), 1024), inline: true },
      { name: `❔ Vielleicht (${maybe.length})`, value: clip(list(maybe, 15), 1024), inline: true },
      { name: `❌ Absagen (${declined.length})`, value: clip(list(declined, 15), 1024), inline: true },
    )
    .setFooter({ text: `Event-ID: ${ev.id} • Zeitzone: ${ev.timezone}` })
    .setTimestamp(ev.startsAt);
  if (wait.length) embed.addFields({ name: `🕒 Warteliste (${wait.length})`, value: clip(list(wait, 15), 1024) });
  if (ev.imageUrl) embed.setImage(ev.imageUrl);
  return embed;
}

export function buildEventButtons(ev: Event) {
  const disabled = ev.closed || ev.cancelled;
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`events:rsvp:${ev.id}:GOING`).setLabel('Zusagen').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(disabled),
      new ButtonBuilder().setCustomId(`events:rsvp:${ev.id}:MAYBE`).setLabel('Vielleicht').setEmoji('❔').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
      new ButtonBuilder().setCustomId(`events:rsvp:${ev.id}:DECLINED`).setLabel('Absagen').setEmoji('❌').setStyle(ButtonStyle.Danger).setDisabled(disabled),
      new ButtonBuilder().setCustomId(`events:ics:${ev.id}`).setLabel('Kalender').setEmoji('🗓️').setStyle(ButtonStyle.Secondary),
    ),
  ];
}

/** iCalendar-Datei, damit Teilnehmer das Event in ihren Kalender übernehmen können. */
export function buildIcs(ev: Event): string {
  const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`);
  const end = new Date(ev.startsAt.getTime() + ev.durationMinutes * 60_000);
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//VoxelBot//Events//DE', 'BEGIN:VEVENT',
    `UID:${ev.id}@voxel-bot`, `DTSTAMP:${fmt(new Date())}`, `DTSTART:${fmt(ev.startsAt)}`, `DTEND:${fmt(end)}`,
    `SUMMARY:${esc(ev.title)}`, `DESCRIPTION:${esc(ev.description)}`, 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
}
