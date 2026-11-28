import {
  type Client,
  type ClientEvents,
  type Interaction,
  MessageFlags,
  type RepliableInteraction,
} from 'discord.js';
import type { BotContext, BotModule, ModuleName, SlashCommand } from './types.js';
import { errorEmbed } from '../lib/embeds.js';

interface ModuleHealth {
  errors: number[]; // Zeitstempel der letzten Fehler
  degradedUntil: number;
  totalErrors: number;
}

const ERROR_WINDOW_MS = 5 * 60_000;
const ERROR_THRESHOLD = 25;
const DEGRADE_MS = 2 * 60_000;

/** Ermittelt die Guild-ID aus beliebigen discord.js-Event-Argumenten. */
export function guildIdOf(arg: unknown): string | null {
  if (!arg || typeof arg !== 'object') return null;
  const a = arg as Record<string, any>;
  if (typeof a.guildId === 'string') return a.guildId;
  if (a.guild && typeof a.guild.id === 'string') return a.guild.id;
  if (a.message && typeof a.message.guildId === 'string') return a.message.guildId;
  // Guild-Objekt selbst (guildCreate/guildDelete)
  if (typeof a.id === 'string' && 'members' in a && 'channels' in a) return a.id;
  return null;
}

/**
 * Lädt Module, verteilt Discord-Events und Interaktionen und kapselt jeden Modulaufruf.
 * Ein Fehler in einem Modul wird geloggt, gezählt und kann das Modul vorübergehend drosseln
 * ("Circuit Breaker") – der restliche Bot läuft weiter.
 */
export class ModuleManager {
  readonly modules = new Map<ModuleName, BotModule<any>>();
  private commands = new Map<string, { mod: BotModule<any>; cmd: SlashCommand }>();
  private health = new Map<ModuleName, ModuleHealth>();
  /** Zusätzlicher Resolver für dynamische (benutzerdefinierte) Guild-Commands */
  dynamicCommandHandler?: (interaction: Interaction) => Promise<boolean>;

  constructor(private ctx: BotContext) {}

  register(mod: BotModule<any>) {
    if (this.modules.has(mod.name)) throw new Error(`Modul ${mod.name} doppelt registriert`);
    this.modules.set(mod.name, mod);
    this.ctx.settings.register(mod);
    this.health.set(mod.name, { errors: [], degradedUntil: 0, totalErrors: 0 });
    for (const cmd of mod.commands ?? []) {
      if (this.commands.has(cmd.data.name)) throw new Error(`Command /${cmd.data.name} doppelt registriert`);
      this.commands.set(cmd.data.name, { mod, cmd });
    }
  }

  allCommandData() {
    return [...this.commands.values()].map((c) => c.cmd.data);
  }

  healthReport() {
    const now = Date.now();
    return [...this.modules.values()].map((m) => {
      const h = this.health.get(m.name)!;
      return {
        name: m.name,
        displayName: m.displayName,
        degraded: h.degradedUntil > now,
        recentErrors: h.errors.filter((t) => now - t < ERROR_WINDOW_MS).length,
        totalErrors: h.totalErrors,
      };
    });
  }

  private isDegraded(name: ModuleName) {
    return (this.health.get(name)?.degradedUntil ?? 0) > Date.now();
  }

  private recordError(mod: BotModule<any>, where: string, err: unknown) {
    const h = this.health.get(mod.name)!;
    const now = Date.now();
    h.totalErrors++;
    h.errors = h.errors.filter((t) => now - t < ERROR_WINDOW_MS);
    h.errors.push(now);
    this.ctx.logger.error({ err, module: mod.name, where }, `Fehler im Modul ${mod.name} (${where})`);
    if (h.errors.length >= ERROR_THRESHOLD && h.degradedUntil < now) {
      h.degradedUntil = now + DEGRADE_MS;
      this.ctx.logger.warn({ module: mod.name }, `Modul ${mod.name} wird wegen gehäufter Fehler für 2 Minuten pausiert`);
      this.ctx.bus.publish(null, 'module:degraded', { module: mod.name, until: h.degradedUntil });
    }
  }

  /** Führt fn isoliert aus – Fehler verlassen niemals das Modul. */
  async safeRun(mod: BotModule<any>, where: string, fn: () => unknown): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.recordError(mod, where, err);
    }
  }

  /** Bindet alle Modul-Event-Handler an den Client. */
  attach(client: Client) {
    const byEvent = new Map<keyof ClientEvents, BotModule<any>[]>();
    for (const mod of this.modules.values()) {
      for (const ev of Object.keys(mod.events ?? {}) as (keyof ClientEvents)[]) {
        if (!byEvent.has(ev)) byEvent.set(ev, []);
        byEvent.get(ev)!.push(mod);
      }
    }
    for (const [ev, mods] of byEvent) {
      client.on(ev, (...args: unknown[]) => {
        // erstes Argument mit Server-Bezug (z. B. messageDeleteBulk: Collection, Kanal)
        const guildId = args.map(guildIdOf).find((x) => x) ?? null;
        for (const mod of mods) {
          if (this.isDegraded(mod.name)) continue;
          void this.safeRun(mod, `event:${ev}`, async () => {
            if (guildId && mod.toggleable && !(await this.ctx.settings.isEnabled(guildId, mod.name))) return;
            if (!guildId && ev !== 'clientReady' && mod.name !== 'core') {
              // Nur Guild-Events verarbeiten (DMs ignorieren), außer im Core-Modul
              return;
            }
            await (mod.events as any)[ev](this.ctx, ...args);
          });
        }
      });
    }
    client.on('interactionCreate', (i) => void this.handleInteraction(i));
  }

  private async replyError(i: RepliableInteraction, text: string) {
    const payload = { embeds: [errorEmbed(text)], flags: MessageFlags.Ephemeral } as const;
    try {
      if (i.deferred || i.replied) await i.followUp(payload);
      else await i.reply(payload);
    } catch {
      /* Interaktion evtl. abgelaufen */
    }
  }

  async handleInteraction(i: Interaction) {
    if (i.isChatInputCommand() || i.isAutocomplete()) {
      const entry = this.commands.get(i.commandName);
      if (!entry) {
        if (this.dynamicCommandHandler) await this.dynamicCommandHandler(i).catch((err) => this.ctx.logger.error({ err }, 'Custom-Command-Fehler'));
        return;
      }
      const { mod, cmd } = entry;
      if (!i.inGuild()) {
        if (i.isChatInputCommand()) await this.replyError(i, 'Dieser Befehl funktioniert nur auf Servern.');
        return;
      }
      if (mod.toggleable && !(await this.ctx.settings.isEnabled(i.guildId, mod.name))) {
        if (i.isChatInputCommand()) await this.replyError(i, `Das Modul **${mod.displayName}** ist auf diesem Server deaktiviert.`);
        else await i.respond([]).catch(() => {});
        return;
      }
      if (this.isDegraded(mod.name)) {
        if (i.isChatInputCommand()) await this.replyError(i, 'Dieses Modul ist kurzzeitig nicht verfügbar. Bitte gleich erneut versuchen.');
        return;
      }
      if (i.isAutocomplete()) {
        if (cmd.autocomplete) await this.safeRun(mod, `autocomplete:${i.commandName}`, () => cmd.autocomplete!(i, this.ctx));
        return;
      }
      try {
        await cmd.execute(i, this.ctx);
      } catch (err) {
        this.recordError(mod, `command:/${i.commandName}`, err);
        await this.replyError(i, 'Beim Ausführen ist ein Fehler aufgetreten. Das Team wurde informiert.');
      }
      return;
    }

    if (i.isMessageComponent() || i.isModalSubmit()) {
      const prefix = i.customId.split(':')[0] as ModuleName;
      const mod = this.modules.get(prefix);
      if (!mod?.handleComponent) return;
      if (i.inGuild() && mod.toggleable && !(await this.ctx.settings.isEnabled(i.guildId, mod.name))) {
        await this.replyError(i, `Das Modul **${mod.displayName}** ist deaktiviert.`);
        return;
      }
      try {
        await mod.handleComponent(i, this.ctx);
      } catch (err) {
        this.recordError(mod, `component:${i.customId}`, err);
        await this.replyError(i, 'Diese Aktion ist fehlgeschlagen.');
      }
    }
  }

  async runReadyHooks() {
    for (const mod of this.modules.values()) {
      if (mod.onReady) await this.safeRun(mod, 'onReady', () => mod.onReady!(this.ctx));
    }
  }
}
