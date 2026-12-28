import type { CommandHandler, RegisteredCommand } from './types.js';

/**
 * Central command & alias registry with conflict detection and owner-scoped unregistration.
 */
export class CommandRegistry {
  private readonly lookupMap = new Map<string, RegisteredCommand>();
  private readonly registeredCommands: RegisteredCommand[] = [];

  register(handler: CommandHandler, ownerKey = 'core'): void {
    const primaryName = handler.name.trim().toLowerCase();
    if (!primaryName) {
      throw new Error('Command name cannot be empty');
    }

    const keysToRegister = [primaryName];
    for (const rawAlias of handler.aliases ?? []) {
      const alias = rawAlias.trim().toLowerCase();
      if (!alias) {
        throw new Error(`Command "${primaryName}" has an empty alias`);
      }
      if (keysToRegister.includes(alias)) {
        throw new Error(`Command "${primaryName}" has duplicate alias "${alias}"`);
      }
      keysToRegister.push(alias);
    }

    for (const key of keysToRegister) {
      const existing = this.lookupMap.get(key);
      if (existing) {
        throw new Error(
          `Command or alias "${key}" is already registered by "${existing.ownerKey}"`,
        );
      }
    }

    const entry: RegisteredCommand = { handler, ownerKey };
    for (const key of keysToRegister) {
      this.lookupMap.set(key, entry);
    }
    this.registeredCommands.push(entry);
  }

  unregisterByOwner(ownerKey: string): number {
    let removed = 0;
    for (const [key, entry] of this.lookupMap.entries()) {
      if (entry.ownerKey === ownerKey) {
        this.lookupMap.delete(key);
      }
    }

    for (let i = this.registeredCommands.length - 1; i >= 0; i--) {
      const entry = this.registeredCommands[i];
      if (entry && entry.ownerKey === ownerKey) {
        this.registeredCommands.splice(i, 1);
        removed += 1;
      }
    }

    return removed;
  }

  resolve(nameOrAlias: string): RegisteredCommand | undefined {
    return this.lookupMap.get(nameOrAlias.trim().toLowerCase());
  }

  list(): readonly RegisteredCommand[] {
    return [...this.registeredCommands];
  }
}
