import { EventEmitter } from 'node:events';

export interface LiveMessage {
  guildId: string | null; // null = global (z. B. Bot-Status)
  type: string;
  payload: unknown;
}

/**
 * Interner Event-Bus. Module melden Änderungen, der WebSocket-Server
 * leitet sie an die Dashboard-Clients des jeweiligen Servers weiter.
 */
export class LiveBus extends EventEmitter {
  publish(guildId: string | null, type: string, payload: unknown = {}) {
    this.emit('live', { guildId, type, payload } satisfies LiveMessage);
  }
}
