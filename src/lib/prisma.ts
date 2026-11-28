import { PrismaClient } from '@prisma/client';

/** Einzige PrismaClient-Instanz der Anwendung. */
export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

/** Stellt sicher, dass ein Guild-Datensatz existiert (alle Fremdschlüssel hängen daran). */
const knownGuilds = new Set<string>();

export async function ensureGuild(id: string, name?: string) {
  if (!name && knownGuilds.has(id)) return;
  await prisma.guild.upsert({
    where: { id },
    create: { id, name: name ?? '' },
    update: name ? { name, leftAt: null } : {},
  });
  knownGuilds.add(id);
}
