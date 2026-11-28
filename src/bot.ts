import {
  Client, Events, GatewayIntentBits, Options, Partials, type RESTPostAPIChatInputApplicationCommandsJSONBody, SlashCommandBuilder,
} from 'discord.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { LiveBus } from './core/bus.js';
import { SettingsService } from './core/settings.js';
import { ModuleManager } from './core/moduleManager.js';
import { Scheduler } from './core/scheduler.js';
import type { BotContext } from './core/types.js';
import { coreModule } from './modules/core/index.js';
import { eventsModule } from './modules/events/index.js';
import { levelingModule } from './modules/leveling/index.js';
import { moderationModule } from './modules/moderation/index.js';
import { rolesModule } from './modules/roles/index.js';
import { scoreboardsModule } from './modules/scoreboards/index.js';
import { automationModule, handleCustomCommand } from './modules/automation/index.js';

export const ALL_MODULES = [coreModule, eventsModule, levelingModule, moderationModule, rolesModule, scoreboardsModule, automationModule];

export interface Bot {
  client: Client;
  ctx: BotContext;
  manager: ModuleManager;
  scheduler: Scheduler;
  startedAt: number;
}

export function createClient() {
  return new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,        // privilegiert: Beitritte, Autorollen, Raid-Schutz
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,      // privilegiert: XP, AutoMod, Trigger
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildModeration,
    ],
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.GuildMember, Partials.User],
    allowedMentions: { parse: ['users'], repliedUser: false },
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 200 }),
    sweepers: { ...Options.DefaultSweeperSettings, messages: { interval: 3600, lifetime: 6 * 3600 } },
  });
}

/** Baut den Bot zusammen, registriert alle Module und bindet Events. */
export function buildBot(opts: { devGuildId?: string | null } = {}): Bot {
  const client = createClient();
  const bus = new LiveBus();
  bus.setMaxListeners(100);
  const settings = new SettingsService();
  let manager: ModuleManager;

  const ctx: BotContext = {
    client, settings, bus, logger,
    builtinCommandNames: () => manager.allCommandData().map((c) => c.name),
    async syncGuildCommands(guildId: string) {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return;
      const custom = await prisma.customCommand.findMany({ where: { guildId } });
      const body: RESTPostAPIChatInputApplicationCommandsJSONBody[] = custom.map((c) =>
        new SlashCommandBuilder().setName(c.name).setDescription(c.description.slice(0, 100) || 'Eigener Befehl').toJSON());
      if (opts.devGuildId && guildId === opts.devGuildId) body.unshift(...manager.allCommandData());
      await guild.commands.set(body);
    },
  };
  manager = new ModuleManager(ctx);
  for (const mod of ALL_MODULES) manager.register(mod);
  manager.dynamicCommandHandler = (i) => handleCustomCommand(ctx, i);
  manager.attach(client);
  const scheduler = new Scheduler(ctx, manager);
  const bot: Bot = { client, ctx, manager, scheduler, startedAt: Date.now() };

  client.once(Events.ClientReady, async (c) => {
    logger.info(`Eingeloggt als ${c.user.tag} – ${c.guilds.cache.size} Server`);
    try {
      await deployCommands(bot, opts.devGuildId ?? null);
    } catch (err) {
      logger.error({ err }, 'Slash-Commands konnten nicht registriert werden');
    }
    await manager.runReadyHooks();
    scheduler.start();
    bus.publish(null, 'bot:ready', { guilds: c.guilds.cache.size });
  });
  client.on(Events.Error, (err) => logger.error({ err }, 'Discord-Client-Fehler'));
  client.on(Events.Warn, (w) => logger.warn(w));
  client.on(Events.ShardDisconnect, () => bus.publish(null, 'bot:status', { online: false }));
  client.on(Events.ShardResume, () => bus.publish(null, 'bot:status', { online: true }));
  client.rest.on('rateLimited', (info) => logger.debug({ route: info.route, retryAfter: info.retryAfter }, 'Rate-Limit – discord.js wartet automatisch'));
  return bot;
}

/** Registriert Slash-Commands: im Dev-Server sofort, sonst global (Bulk-Overwrite, idempotent). */
export async function deployCommands(bot: Bot, devGuildId: string | null) {
  const data = bot.manager.allCommandData();
  if (devGuildId) {
    await bot.ctx.syncGuildCommands(devGuildId);
    logger.info(`${data.length} Commands im Dev-Server ${devGuildId} registriert`);
  } else {
    await bot.client.application!.commands.set(data);
    logger.info(`${data.length} globale Commands registriert`);
  }
}
