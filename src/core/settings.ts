import type { z } from 'zod';
import { prisma, ensureGuild } from '../lib/prisma.js';
import type { BotModule, ModuleName } from './types.js';

interface CacheEntry { enabled: boolean; config: unknown; at: number }

const TTL_MS = 60_000;

/**
 * Liefert Modul-Status und -Konfiguration pro Server (mit kurzem In-Memory-Cache).
 * Konfigurationen werden immer gegen das zod-Schema des Moduls validiert und mit Defaults aufgefüllt.
 */
export class SettingsService {
  private cache = new Map<string, CacheEntry>();
  private timezoneCache = new Map<string, { tz: string; at: number }>();
  private modules = new Map<ModuleName, BotModule<any>>();

  register(mod: BotModule<any>) {
    this.modules.set(mod.name, mod);
  }

  getModuleDef(name: ModuleName) {
    return this.modules.get(name);
  }

  listModules() {
    return [...this.modules.values()];
  }

  private key(guildId: string, module: string) {
    return `${guildId}:${module}`;
  }

  async get<C>(guildId: string, name: ModuleName): Promise<{ enabled: boolean; config: C }> {
    const k = this.key(guildId, name);
    const hit = this.cache.get(k);
    if (hit && Date.now() - hit.at < TTL_MS) return { enabled: hit.enabled, config: hit.config as C };
    const def = this.modules.get(name);
    if (!def) throw new Error(`Unbekanntes Modul ${name}`);
    const row = await prisma.guildModule.findUnique({ where: { guildId_module: { guildId, module: name } } });
    const parsed = def.configSchema.safeParse(row?.config ?? {});
    const config = parsed.success ? parsed.data : def.configSchema.parse({});
    const enabled = def.toggleable ? (row?.enabled ?? def.defaultEnabled) : true;
    this.cache.set(k, { enabled, config, at: Date.now() });
    return { enabled, config: config as C };
  }

  async isEnabled(guildId: string, name: ModuleName): Promise<boolean> {
    return (await this.get(guildId, name)).enabled;
  }

  async config<C>(guildId: string, name: ModuleName): Promise<C> {
    return (await this.get<C>(guildId, name)).config;
  }

  async setEnabled(guildId: string, name: ModuleName, enabled: boolean) {
    const def = this.modules.get(name);
    if (!def) throw new Error(`Unbekanntes Modul ${name}`);
    if (!def.toggleable) throw new Error('Dieses Modul kann nicht deaktiviert werden.');
    await ensureGuild(guildId);
    await prisma.guildModule.upsert({
      where: { guildId_module: { guildId, module: name } },
      create: { guildId, module: name, enabled },
      update: { enabled },
    });
    this.cache.delete(this.key(guildId, name));
  }

  /** Validiert und speichert eine (Teil-)Konfiguration. Wirft ZodError bei ungültigen Werten. */
  async updateConfig<C>(guildId: string, name: ModuleName, patch: Record<string, unknown>): Promise<C> {
    const def = this.modules.get(name);
    if (!def) throw new Error(`Unbekanntes Modul ${name}`);
    const current = (await this.get<Record<string, unknown>>(guildId, name)).config;
    const merged = def.configSchema.parse({ ...current, ...patch }) as C;
    await ensureGuild(guildId);
    await prisma.guildModule.upsert({
      where: { guildId_module: { guildId, module: name } },
      create: { guildId, module: name, enabled: def.defaultEnabled, config: merged as object },
      update: { config: merged as object },
    });
    this.cache.delete(this.key(guildId, name));
    return merged;
  }

  async guildTimezone(guildId: string): Promise<string> {
    const hit = this.timezoneCache.get(guildId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.tz;
    const g = await prisma.guild.findUnique({ where: { id: guildId }, select: { timezone: true } });
    const tz = g?.timezone ?? 'Europe/Berlin';
    this.timezoneCache.set(guildId, { tz, at: Date.now() });
    return tz;
  }

  invalidateGuild(guildId: string) {
    for (const k of this.cache.keys()) if (k.startsWith(`${guildId}:`)) this.cache.delete(k);
    this.timezoneCache.delete(guildId);
  }
}

export type InferConfig<S extends z.ZodTypeAny> = z.output<S>;
