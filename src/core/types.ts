import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
  ClientEvents,
  MessageComponentInteraction,
  ModalSubmitInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { SettingsService } from './settings.js';
import type { LiveBus } from './bus.js';

export type ModuleName = 'core' | 'events' | 'leveling' | 'moderation' | 'roles' | 'scoreboards' | 'automation';

export interface BotContext {
  client: Client;
  settings: SettingsService;
  bus: LiveBus;
  logger: Logger;
  /** Registriert die Guild-spezifischen Slash-Commands (benutzerdefinierte Befehle) neu */
  syncGuildCommands(guildId: string): Promise<void>;
  /** Namen aller fest eingebauten Commands (Kollisionsschutz) */
  builtinCommandNames(): string[];
}

export interface SlashCommand {
  /** Ergebnis von SlashCommandBuilder#toJSON() */
  data: RESTPostAPIChatInputApplicationCommandsJSONBody;
  execute(interaction: ChatInputCommandInteraction, ctx: BotContext): Promise<unknown>;
  autocomplete?(interaction: AutocompleteInteraction, ctx: BotContext): Promise<unknown>;
}

export type ComponentInteraction = MessageComponentInteraction | ModalSubmitInteraction;

export type ModuleEventHandlers = {
  [K in keyof ClientEvents]?: (ctx: BotContext, ...args: ClientEvents[K]) => Promise<unknown> | unknown;
};

export interface ScheduledTask {
  name: string;
  intervalMs: number;
  run(ctx: BotContext): Promise<unknown>;
}

export interface BotModule<C = unknown> {
  name: ModuleName;
  displayName: string;
  description: string;
  /** Kann im Dashboard/über /module deaktiviert werden? (core: nein) */
  toggleable: boolean;
  defaultEnabled: boolean;
  /** zod-Schema mit Default-Werten für die Modul-Konfiguration */
  configSchema: z.ZodType<C, z.ZodTypeDef, unknown>;
  commands?: SlashCommand[];
  events?: ModuleEventHandlers;
  /** customId-Präfix "<name>:" wird an diese Funktion geroutet */
  handleComponent?(interaction: ComponentInteraction, ctx: BotContext): Promise<unknown>;
  tasks?: ScheduledTask[];
  onReady?(ctx: BotContext): Promise<unknown>;
}
