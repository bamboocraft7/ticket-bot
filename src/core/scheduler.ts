import type { BotContext, BotModule, ScheduledTask } from './types.js';
import type { ModuleManager } from './moduleManager.js';

/**
 * Führt periodische Modul-Aufgaben aus (Erinnerungen, Tempban-Ablauf, geplante Nachrichten …).
 * Alle Zustände liegen in der Datenbank → nach einem Neustart wird nahtlos weitergemacht.
 * Ein Task läuft nie parallel zu sich selbst.
 */
export class Scheduler {
  private timers: NodeJS.Timeout[] = [];
  private running = new Set<string>();

  constructor(private ctx: BotContext, private manager: ModuleManager) {}

  start() {
    for (const mod of this.manager.modules.values()) {
      for (const task of mod.tasks ?? []) this.schedule(mod, task);
    }
  }

  private schedule(mod: BotModule<any>, task: ScheduledTask) {
    const id = `${mod.name}:${task.name}`;
    const tick = async () => {
      if (this.running.has(id)) return;
      this.running.add(id);
      try {
        await this.manager.safeRun(mod, `task:${task.name}`, () => task.run(this.ctx));
      } finally {
        this.running.delete(id);
      }
    };
    // leicht versetzter Start, damit nicht alle Tasks gleichzeitig feuern
    const first = setTimeout(() => void tick(), 3_000 + Math.random() * 5_000);
    const t = setInterval(() => void tick(), task.intervalMs);
    this.timers.push(first, t);
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
}
