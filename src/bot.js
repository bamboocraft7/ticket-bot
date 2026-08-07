const {
  Client,
  GatewayIntentBits,
  Events,
  EmbedBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ChannelType,
  PermissionFlagsBits,
  Colors,
} = require('discord.js');

const config = require('./config');
const db = require('./db');
const { registerActions } = require('./actions');

const OPEN_BTN = 'ticket_open';
const TOPIC_SELECT = 'ticket_topic';
const CANCEL_BTN = 'ticket_cancel';
const CLOSE_BTN = 'ticket_close';
const CLAIM_BTN = 'ticket_claim';
const REOPEN_BTN = 'ticket_reopen';

const TOPICS = [
  { label: 'Allgemeine Frage', emoji: '💬', value: 'allgemein' },
  { label: 'Bug / Fehler', emoji: '🐛', value: 'bug' },
  { label: 'Technischer Support', emoji: '🎮', value: 'support' },
  { label: 'Zahlung / Refund', emoji: '💳', value: 'zahlung' },
  { label: 'Sonstiges', emoji: '📢', value: 'sonstiges' },
];

const TOPIC_LABELS = Object.fromEntries(TOPICS.map((t) => [t.value, `${t.emoji} ${t.label}`]));

function generateTicketId() {
  return 'T-' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
}

function buildPanel(title, description) {
  const embed = new EmbedBuilder()
    .setColor(Colors.Blurple)
    .setTitle(title)
    .setDescription(description)
    .setFooter({ text: 'Unser Team hilft dir gerne weiter' })
    .setTimestamp();
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(OPEN_BTN).setLabel('Ticket erstellen').setStyle(ButtonStyle.Primary).setEmoji('🎫')
  );
  return { embeds: [embed], components: [row] };
}

function ticketControls(claimed) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CLAIM_BTN)
      .setLabel(claimed ? 'Übernommen' : 'Übernehmen')
      .setStyle(claimed ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setEmoji('🙋')
      .setDisabled(Boolean(claimed)),
    new ButtonBuilder().setCustomId(CLOSE_BTN).setLabel('Schließen').setStyle(ButtonStyle.Danger).setEmoji('🔒')
  );
}

function isTeamMember(member) {
  if (!member) return false;
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  const roleId = getSupportRoleId();
  if (roleId && member.roles?.cache?.has(roleId)) return true;
  return false;
}

function getSupportRoleId() {
  return db.getSetting('support_role_id') || config.supportRoleId;
}

function getTicketCategoryId() {
  return db.getSetting('ticket_category_id') || config.ticketCategoryId;
}

function getLogChannelId() {
  return db.getSetting('log_channel_id') || config.logChannelId;
}

function fillPlaceholders(text, { id, topic, user, channel }) {
  return String(text)
    .replaceAll('{id}', id)
    .replaceAll('{topic}', TOPIC_LABELS[topic] || topic)
    .replaceAll('{user}', user)
    .replaceAll('{channel}', channel);
}

function buildWelcomeEmbed({ id, topic, user, channel }) {
  const title = db.getSetting('welcome_title') || `🎫 ${id} – ${TOPIC_LABELS[topic] || topic}`;
  const message =
    db.getSetting('welcome_message') ||
    `**Benutzer:** {user}\n**Status:** Offen\n\nBeschreibe dein Anliegen hier. Unser Team meldet sich so schnell wie möglich bei dir.`;
  const rawColor = db.getSetting('welcome_color');
  let color = Colors.Green;
  if (rawColor) {
    const parsed = /^#?([0-9a-fA-F]{6})$/.exec(rawColor);
    if (parsed) color = parseInt(parsed[1], 16);
  }
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(fillPlaceholders(title, { id, topic, user, channel }))
    .setDescription(fillPlaceholders(message, { id, topic, user, channel }))
    .setTimestamp();
}

function emitEvent(io, event, payload) {
  if (io) io.to('dash').emit(event, payload);
}

async function sendLog(client, embed) {
  const logChannelId = getLogChannelId();
  if (!logChannelId) return;
  const channel = await client.channels.fetch(logChannelId).catch(() => null);
  if (channel) await channel.send({ embeds: [embed] }).catch(() => {});
}

async function collectTranscript(channel) {
  const messages = await channel.messages.fetch({ limit: 100 });
  return [...messages.values()]
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .map((m) => ({
      author: m.author?.tag || 'Unbekannt',
      bot: m.author?.bot || false,
      content: m.content || (m.attachments.size ? '[Anhang]' : '[Embed / System]'),
      timestamp: m.createdTimestamp,
    }));
}

async function finishClose(client, io, ticket, actor) {
  const channel = await client.channels.fetch(ticket.channel_id).catch(() => null);
  let transcript = [];
  if (channel) {
    transcript = await collectTranscript(channel);
    try {
      await channel.permissionOverwrites.delete(ticket.user_id);
    } catch (err) {}
  }
  db.closeTicket(ticket.id, actor, JSON.stringify(transcript));
  emitEvent(io, 'ticket:update', db.getTicket(ticket.id));

  const embed = new EmbedBuilder()
    .setColor(Colors.Red)
    .setTitle(`🔒 Ticket ${ticket.id} geschlossen`)
    .setDescription(`Geschlossen von **${actor}**\nDer Channel wird in 10 Sekunden gelöscht.`)
    .setTimestamp();

  if (channel) {
    const reopenRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(REOPEN_BTN).setLabel('Wieder öffnen').setStyle(ButtonStyle.Success).setEmoji('🔓')
    );
    await channel.send({ embeds: [embed], components: [reopenRow] }).catch(() => {});
    setTimeout(() => channel.delete('Ticket geschlossen').catch(() => {}), 10_000);
  }
  await sendLog(client, embed);
}

async function registerCommands(client) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) {
    console.warn('Guild nicht gefunden – Slash-Commands werden nicht registriert');
    return;
  }
  await guild.commands.set([
    {
      name: 'setup',
      description: 'Erstellt das Ticket-Panel in diesem Channel',
      defaultMemberPermissions: PermissionFlagsBits.ManageGuild,
      options: [
        { name: 'titel', description: 'Titel des Panels', type: 3, required: false },
        { name: 'beschreibung', description: 'Beschreibung des Panels', type: 3, required: false },
      ],
    },
    {
      name: 'setrole',
      description: 'Setzt die Support-Team-Rolle, die Tickets sehen und bearbeiten darf',
      defaultMemberPermissions: PermissionFlagsBits.ManageGuild,
      options: [
        { name: 'rolle', description: 'Die Support-Rolle', type: 8, required: true },
        { name: 'kategorie', description: 'Kategorie für Ticket-Channels', type: 7, required: false },
      ],
    },
  ]);
  console.log('Slash-Commands registriert');
}

async function handleInteraction(client, io, interaction) {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'setup') {
      await interaction.deferReply({ ephemeral: true });
      const title = interaction.options.getString('titel') || '🎫 Support Ticket';
      const description =
        interaction.options.getString('beschreibung') ||
        'Klicke auf **Ticket erstellen**, um dein Anliegen zu melden. Unser Team kümmert sich umgehend um dich.';
      const message = await interaction.channel.send(buildPanel(title, description));
      db.setSetting('panel_channel_id', interaction.channel.id);
      db.setSetting('panel_message_id', message.id);
      await interaction.editReply({ content: `✅ Panel erstellt in ${interaction.channel}`, ephemeral: true });
      return;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'setrole') {
      await interaction.deferReply({ ephemeral: true });
      const role = interaction.options.getRole('rolle');
      const category = interaction.options.getChannel('kategorie');
      if (role) {
        db.setSetting('support_role_id', role.id);
        await interaction.editReply({ content: `✅ Support-Rolle gesetzt: ${role}`, ephemeral: true });
      }
      if (category && category.type === ChannelType.GuildCategory) {
        db.setSetting('ticket_category_id', category.id);
        await interaction.editReply({
          content: `✅ Support-Rolle: ${role}  |  Kategorie: **${category.name}**`,
          ephemeral: true,
        });
      }
      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId === OPEN_BTN) {
        const open = db.getOpenTicketByUser(interaction.user.id);
        if (open) {
          const channel = await interaction.guild.channels.fetch(open.channel_id).catch(() => null);
          if (channel) {
            await interaction.reply({ content: `Du hast bereits ein offenes Ticket: <#${open.channel_id}>`, ephemeral: true });
            return;
          }
          db.closeTicket(open.id, 'Automatik (Channel gelöscht)', JSON.stringify([]));
          emitEvent(io, 'ticket:update', db.getTicket(open.id));
        }
        const row = new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(TOPIC_SELECT)
            .setPlaceholder('Wähle das Thema deines Tickets')
            .addOptions(TOPICS.map((t) => ({ label: `${t.emoji} ${t.label}`, value: t.value })))
        );
        const cancelRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(CANCEL_BTN).setLabel('Abbrechen').setStyle(ButtonStyle.Secondary)
        );
        await interaction.reply({ content: '🎫 Wähle das Thema deines Tickets:', components: [row, cancelRow], ephemeral: true });
        return;
      }

      if (interaction.customId === CANCEL_BTN) {
        await interaction.update({ content: 'Ticket-Erstellung abgebrochen.', components: [] });
        return;
      }

      if (interaction.customId === CLAIM_BTN) {
        if (!isTeamMember(interaction.member)) {
          await interaction.reply({ content: '❌ Nur Teammitglieder können Tickets übernehmen.', ephemeral: true });
          return;
        }
        const ticket = db.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
          await interaction.reply({ content: 'Dieser Channel ist kein Ticket.', ephemeral: true });
          return;
        }
        if (ticket.status !== 'open') {
          await interaction.reply({ content: 'Ticket ist nicht mehr offen.', ephemeral: true });
          return;
        }
        if (ticket.claimed_by) {
          await interaction.reply({
            content: `Dieses Ticket wird bereits von <@${ticket.claimed_by}> bearbeitet.`,
            ephemeral: true,
          });
          return;
        }
        db.claimTicket(ticket.id, interaction.user.id, interaction.user.tag);
        emitEvent(io, 'ticket:update', db.getTicket(ticket.id));
        await interaction.update({ components: [ticketControls(true)] });
        await interaction.channel.send(
          `🙋 **${interaction.user}** hat dieses Ticket übernommen und kümmert sich jetzt darum.`
        );
        return;
      }

      if (interaction.customId === CLOSE_BTN) {
        const ticket = db.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
          await interaction.reply({ content: 'Dieser Channel ist kein Ticket.', ephemeral: true });
          return;
        }
        if (ticket.status !== 'open') {
          await interaction.reply({ content: 'Ticket ist bereits geschlossen.', ephemeral: true });
          return;
        }
        if (!isTeamMember(interaction.member)) {
          await interaction.reply({ content: '❌ Nur Teammitglieder können Tickets schließen.', ephemeral: true });
          return;
        }
        await finishClose(client, io, ticket, interaction.user.tag);
        await interaction.reply({ content: '🔒 Ticket wird geschlossen…', ephemeral: true }).catch(() => {});
        return;
      }

      if (interaction.customId === REOPEN_BTN) {
        const ticket = db.getTicketByChannel(interaction.channel.id);
        if (!ticket || ticket.status !== 'closed') {
          await interaction.reply({ content: 'Nicht möglich.', ephemeral: true });
          return;
        }
        if (!isTeamMember(interaction.member)) {
          await interaction.reply({ content: '❌ Nur Teammitglieder können Tickets wieder öffnen.', ephemeral: true });
          return;
        }
        await interaction.channel.permissionOverwrites.edit(ticket.user_id, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
        });
        db.reopenTicket(ticket.id);
        await interaction.channel.send({
          content: `🔄 Ticket wurde wieder geöffnet (von **${interaction.user.tag}**).`,
          components: [ticketControls(Boolean(db.getTicket(ticket.id).claimed_by))],
        });
        emitEvent(io, 'ticket:update', db.getTicket(ticket.id));
        return;
      }
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === TOPIC_SELECT) {
      const topic = interaction.values[0];
      await interaction.deferReply({ ephemeral: true });

      const existing = db.getOpenTicketByUser(interaction.user.id);
      if (existing) {
        await interaction.editReply({ content: `Du hast bereits ein offenes Ticket: <#${existing.channel_id}>` });
        return;
      }

      const category = getTicketCategoryId() ? interaction.guild.channels.cache.get(getTicketCategoryId()) : null;
      const supportRoleId = getSupportRoleId();
      const channel = await interaction.guild.channels.create({
        name:
          `ticket-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) || 'user'}`,
        type: ChannelType.GuildText,
        parent: category ? category.id : undefined,
        topic: `Ticket von ${interaction.user.tag} – ${TOPIC_LABELS[topic] || topic}`,
        permissionOverwrites: [
          { id: interaction.guild.roles.everyone, deny: [PermissionFlagsBits.ViewChannel] },
          {
            id: interaction.user.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.AttachFiles,
            ],
          },
          ...(supportRoleId
            ? [
                {
                  id: supportRoleId,
                  allow: [
                    PermissionFlagsBits.ViewChannel,
                    PermissionFlagsBits.SendMessages,
                    PermissionFlagsBits.ReadMessageHistory,
                    PermissionFlagsBits.AttachFiles,
                  ],
                },
              ]
            : []),
        ],
      });

      const id = generateTicketId();
      db.createTicket({
        id,
        channel_id: channel.id,
        user_id: interaction.user.id,
        user_name: interaction.user.tag,
        topic,
      });

      const embed = buildWelcomeEmbed({ id, topic, user: interaction.user, channel });

      const roleMention = supportRoleId ? `<@&${supportRoleId}>` : '';
      await channel.send({ content: roleMention || undefined, embeds: [embed], components: [ticketControls()] });
      emitEvent(io, 'ticket:new', db.getTicket(id));

      await sendLog(
        client,
        new EmbedBuilder()
          .setColor(Colors.Green)
          .setTitle(`🎫 Neues Ticket ${id}`)
          .setDescription(`${interaction.user} hat ein Ticket eröffnet (${TOPIC_LABELS[topic] || topic})\n${channel}`)
          .setTimestamp()
      );

      await interaction.editReply({ content: `✅ Dein Ticket wurde erstellt: ${channel}` });
    }
  } catch (err) {
    console.error('Interaktionsfehler:', err);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: '❌ Etwas ist schiefgelaufen.', ephemeral: true }).catch(() => {});
      } else {
        await interaction.reply({ content: '❌ Etwas ist schiefgelaufen.', ephemeral: true }).catch(() => {});
      }
    } catch (err2) {}
  }
}

async function startBot(io) {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  });

  client.once(Events.ClientReady, async () => {
    console.log(`Bot online: ${client.user.tag}`);
    await registerCommands(client);
  });

  client.on(Events.InteractionCreate, (interaction) => handleInteraction(client, io, interaction));

  client.on(Events.ChannelDelete, async (channel) => {
    if (channel.type !== ChannelType.GuildText) return;
    const ticket = db.getTicketByChannel(channel.id);
    if (!ticket || ticket.status !== 'open') return;
    db.closeTicket(ticket.id, 'Automatik (Channel gelöscht)', JSON.stringify([]));
    emitEvent(io, 'ticket:update', db.getTicket(ticket.id));
    console.log(`Channel gelöscht – Ticket ${ticket.id} automatisch geschlossen`);
  });

  registerActions({
    async getGuildSetup() {
      return getGuildSetup(client);
    },
    async updateGuildSetup(payload) {
      if (payload.supportRoleId || payload.supportRoleId === null) {
        db.setSetting('support_role_id', payload.supportRoleId || '');
      }
      if (payload.ticketCategoryId || payload.ticketCategoryId === null) {
        db.setSetting('ticket_category_id', payload.ticketCategoryId || '');
      }
      if (payload.logChannelId || payload.logChannelId === null) {
        db.setSetting('log_channel_id', payload.logChannelId || '');
      }
      if (typeof payload.welcomeMessage === 'string') {
        db.setSetting('welcome_message', payload.welcomeMessage);
      }
      if (typeof payload.welcomeTitle === 'string') {
        db.setSetting('welcome_title', payload.welcomeTitle);
      }
      if (payload.welcomeColor) {
        db.setSetting('welcome_color', payload.welcomeColor);
      }
      return await getGuildSetup(client);
    },
    async closeTicket(ticketId, actor) {
      const ticket = db.getTicket(ticketId);
      if (!ticket) throw new Error('Ticket nicht gefunden');
      if (ticket.status !== 'open') throw new Error('Ticket ist bereits geschlossen');
      await finishClose(client, io, ticket, actor);
      return ticket.id;
    },
    async reopenTicket(id) {
      const ticket = db.getTicket(id);
      if (!ticket) throw new Error('Ticket nicht gefunden');
      if (ticket.status === 'open') throw new Error('Ticket ist bereits offen');
      const channel = await client.channels.fetch(ticket.channel_id).catch(() => null);
      if (!channel) throw new Error('Ticket-Channel existiert nicht mehr – Wiedereröffnung nicht möglich');
      await channel.permissionOverwrites.edit(ticket.user_id, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
      });
      db.reopenTicket(ticket.id);
      await channel.send({ content: '🔄 Ticket wurde wieder geöffnet.' });
      emitEvent(io, 'ticket:update', db.getTicket(ticket.id));
      return ticket.id;
    },
    async deleteTicket(id) {
      const ticket = db.getTicket(id);
      if (!ticket) throw new Error('Ticket nicht gefunden');
      const channel = await client.channels.fetch(ticket.channel_id).catch(() => null);
      if (channel && ticket.status === 'closed') {
        await channel.delete('Ticket gelöscht').catch(() => {});
      }
      db.deleteTicket(ticket.id);
      emitEvent(io, 'ticket:deleted', { id: ticket.id });
      console.log(`Ticket ${ticket.id} gelöscht`);
      return ticket.id;
    },
  });

  await client.login(config.token);
  return client;
}

async function getGuildSetup(client) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return null;
  const supportRoleId = getSupportRoleId();
  const ticketCategoryId = getTicketCategoryId();
  const logChannelId = getLogChannelId();
  const roles = guild.roles.cache
    .filter((r) => r.name !== '@everyone')
    .map((r) => ({ id: r.id, name: r.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const categories = guild.channels.cache
    .filter((c) => c.type === ChannelType.GuildCategory)
    .map((c) => ({ id: c.id, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const channels = guild.channels.cache
    .filter((c) => c.type === ChannelType.GuildText)
    .map((c) => ({ id: c.id, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    server: guild.name,
    supportRoleId,
    ticketCategoryId,
    logChannelId,
    welcomeTitle: db.getSetting('welcome_title') || '',
    welcomeMessage: db.getSetting('welcome_message') || '',
    welcomeColor: db.getSetting('welcome_color') || '',
    roles,
    categories,
    channels,
  };
}

module.exports = startBot;
