import {
  type ChatInputCommandInteraction,
  type GuildMember,
  MessageFlags,
  PermissionsBitField,
  type PermissionResolvable,
} from 'discord.js';
import { errorEmbed } from './embeds.js';

/**
 * Laufzeit-Prüfung von Berechtigungen. Zusätzlich zu defaultMemberPermissions der Commands,
 * da Server-Admins Command-Berechtigungen in Discord überschreiben können.
 */
export async function requirePerms(i: ChatInputCommandInteraction, perms: PermissionResolvable): Promise<boolean> {
  const memberPerms = i.memberPermissions;
  if (memberPerms?.has(perms)) return true;
  const names = new PermissionsBitField(perms).toArray().join(', ');
  await i.reply({ embeds: [errorEmbed(`Dir fehlt die Berechtigung: **${names}**`)], flags: MessageFlags.Ephemeral });
  return false;
}

/** Prüft, ob der Bot selbst die Berechtigung im Server hat. */
export async function requireBotPerms(i: ChatInputCommandInteraction, perms: PermissionResolvable): Promise<boolean> {
  const me = i.guild?.members.me;
  if (me?.permissions.has(perms)) return true;
  const names = new PermissionsBitField(perms).toArray().join(', ');
  await i.reply({ embeds: [errorEmbed(`Mir fehlt die Berechtigung: **${names}**`)], flags: MessageFlags.Ephemeral });
  return false;
}

export interface HierarchyInput {
  isOwner: boolean;            // Moderator ist Server-Eigentümer
  moderatorTop: number;        // höchste Rollenposition des Moderators
  targetTop: number;           // höchste Rollenposition des Ziels
  botTop: number;              // höchste Rollenposition des Bots
  targetIsOwner: boolean;
  sameUser: boolean;
}

/** Reine Hierarchie-Logik (testbar). Liefert null wenn erlaubt, sonst eine Fehlermeldung. */
export function checkHierarchy(h: HierarchyInput): string | null {
  if (h.sameUser) return 'Du kannst dich nicht selbst moderieren.';
  if (h.targetIsOwner) return 'Der Server-Eigentümer kann nicht moderiert werden.';
  if (!h.isOwner && h.targetTop >= h.moderatorTop) return 'Das Ziel hat eine gleich hohe oder höhere Rolle als du.';
  if (h.targetTop >= h.botTop) return 'Das Ziel hat eine gleich hohe oder höhere Rolle als ich.';
  return null;
}

export function hierarchyError(moderator: GuildMember, target: GuildMember): string | null {
  const guild = target.guild;
  const me = guild.members.me;
  if (!me) return 'Bot-Mitglied nicht gefunden.';
  return checkHierarchy({
    isOwner: guild.ownerId === moderator.id,
    moderatorTop: moderator.roles.highest.position,
    targetTop: target.roles.highest.position,
    botTop: me.roles.highest.position,
    targetIsOwner: guild.ownerId === target.id,
    sameUser: moderator.id === target.id,
  });
}

/** Kann der Bot diese Rolle vergeben? (unter eigener höchster Rolle, nicht verwaltet, nicht @everyone) */
export function canManageRole(member: GuildMember | null | undefined, roleId: string): boolean {
  if (!member) return false;
  const role = member.guild.roles.cache.get(roleId);
  if (!role || role.managed || role.id === member.guild.id) return false;
  return member.permissions.has(PermissionsBitField.Flags.ManageRoles) && role.position < member.roles.highest.position;
}

/** Rollenprüfung für GuildMember (gecacht) und API-Member (roles: string[]). */
export function memberHasRole(member: unknown, roleId: string): boolean {
  if (!member || typeof member !== 'object') return false;
  const roles = (member as { roles?: unknown }).roles;
  if (Array.isArray(roles)) return roles.includes(roleId);
  if (roles && typeof roles === 'object' && 'cache' in roles) return (roles as { cache: Map<string, unknown> }).cache.has(roleId);
  return false;
}
