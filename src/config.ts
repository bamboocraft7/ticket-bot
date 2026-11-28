import 'dotenv/config';
import { z } from 'zod';

/** Validiert alle Umgebungsvariablen beim Start – fehlerhafte Konfiguration bricht früh und verständlich ab. */
const schema = z.object({
  DISCORD_TOKEN: z.string().min(20, 'DISCORD_TOKEN fehlt'),
  DISCORD_CLIENT_ID: z.string().regex(/^\d{17,20}$/, 'DISCORD_CLIENT_ID muss eine Snowflake-ID sein'),
  DISCORD_CLIENT_SECRET: z.string().min(1, 'DISCORD_CLIENT_SECRET fehlt'),
  DEV_GUILD_ID: z.string().regex(/^\d{17,20}$/).optional().or(z.literal('')),
  DATABASE_URL: z.string().url(),
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET muss mindestens 32 Zeichen lang sein'),
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY muss 32 Byte Hex (64 Zeichen) sein'),
  BOT_OWNER_IDS: z.string().default(''),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
});

export type AppConfig = z.infer<typeof schema> & { ownerIds: string[] };

let cached: AppConfig | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (cached) return cached;
  // Hosting-Panels (Pterodactyl/bot-hosting.net) geben den zugewiesenen Port als SERVER_PORT vor
  const parsed = schema.safeParse({ ...env, PORT: env.PORT || env.SERVER_PORT || undefined });
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  • ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Ungültige Konfiguration (.env):\n${msg}`);
  }
  cached = {
    ...parsed.data,
    ownerIds: parsed.data.BOT_OWNER_IDS.split(',').map((s) => s.trim()).filter(Boolean),
  };
  return cached;
}
