import { EmbedBuilder } from 'discord.js';

export const Colors = {
  brand: 0x7c5cff,
  success: 0x22c55e,
  error: 0xef4444,
  warn: 0xf59e0b,
  info: 0x3b82f6,
  neutral: 0x2b2d31,
} as const;

export const successEmbed = (text: string) => new EmbedBuilder().setColor(Colors.success).setDescription(`✅ ${text}`);
export const errorEmbed = (text: string) => new EmbedBuilder().setColor(Colors.error).setDescription(`❌ ${text}`);
export const infoEmbed = (text: string) => new EmbedBuilder().setColor(Colors.info).setDescription(text);
export const warnEmbed = (text: string) => new EmbedBuilder().setColor(Colors.warn).setDescription(`⚠️ ${text}`);

/** Kürzt Text auf Discord-Limits. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
