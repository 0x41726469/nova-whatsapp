import { readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CommandRegistry } from './command-registry.js';
import type { PluginStateRepository } from './repositories.js';
import type {
  CommandLogger,
  Plugin,
  PluginContext,
  PluginController,
  PluginInfo,
  PluginStatusState,
  PluginToggleResult,
} from './types.js';

interface ManagedPluginEntry {
  plugin: Plugin;
  state: PluginStatusState;
  config: Record<string, unknown>;
  logger: CommandLogger;
  lastError: string | null;
}

export interface PluginManagerOptions {
  registry: CommandRegistry;
  logger: CommandLogger;
  stateRepository?: PluginStateRepository;
}

function isPluginObject(value: unknown): value is Plugin {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<Plugin>;
  return (
    typeof candidate.name === 'string' &&
    typeof candidate.version === 'string' &&
    typeof candidate.description === 'string' &&
    Array.isArray(candidate.commands) &&
    typeof candidate.defaultEnabled === 'boolean' &&
    typeof candidate.defaultConfig === 'object' &&
    candidate.defaultConfig !== null
  );
}

/**
 * Manages plugin lifecycle, dependency checks, runtime enable/disable, and error isolation.
 */
export class PluginManager implements PluginController {
  private readonly registry: CommandRegistry;
  private readonly logger: CommandLogger;
  private readonly stateRepository: PluginStateRepository | undefined;
  private readonly plugins = new Map<string, ManagedPluginEntry>();

  constructor(options: PluginManagerOptions) {
    this.registry = options.registry;
    this.logger = options.logger;
    this.stateRepository = options.stateRepository;
  }

  register(plugin: Plugin): void {
    const normalizedName = plugin.name.trim().toLowerCase();
    if (!normalizedName || normalizedName === 'core') {
      throw new Error(`Invalid plugin name: "${plugin.name}"`);
    }
    if (this.plugins.has(normalizedName)) {
      throw new Error(`Plugin "${normalizedName}" is already registered`);
    }

    const pluginLogger = this.logger.child
      ? this.logger.child({ plugin: normalizedName })
      : this.logger;

    this.plugins.set(normalizedName, {
      plugin: {
        ...plugin,
        name: normalizedName,
      },
      state: 'disabled',
      config: { ...plugin.defaultConfig },
      logger: pluginLogger,
      lastError: null,
    });
  }

  registerMany(plugins: readonly Plugin[]): void {
    for (const plugin of plugins) {
      this.register(plugin);
    }
  }

  /**
   * Discovers and registers plugins from subdirectories containing index.ts or index.js.
   */
  async loadFromDirectory(pluginsDir: string): Promise<number> {
    if (!existsSync(pluginsDir)) {
      return 0;
    }

    const entries = readdirSync(pluginsDir, { withFileTypes: true });
    let loaded = 0;

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const subDir = resolve(pluginsDir, entry.name);
      const tsEntry = join(subDir, 'index.ts');
      const jsEntry = join(subDir, 'index.js');
      const targetFile = existsSync(jsEntry) ? jsEntry : existsSync(tsEntry) ? tsEntry : null;
      if (!targetFile) {
        continue;
      }

      try {
        const mod = (await import(pathToFileURL(targetFile).href)) as Record<string, unknown>;
        const candidate = mod.default ?? mod.plugin;
        if (!isPluginObject(candidate)) {
          this.logger.warn({ file: targetFile }, 'Skipped directory: no valid Plugin export found');
          continue;
        }
        this.register(candidate);
        loaded += 1;
      } catch (error) {
        this.logger.error({ err: error, file: targetFile }, 'Failed to load plugin module');
      }
    }

    return loaded;
  }

  async initializeAll(): Promise<void> {
    for (const [name, entry] of this.plugins.entries()) {
      let shouldEnable = entry.plugin.protected ? true : entry.plugin.defaultEnabled;

      if (this.stateRepository) {
        try {
          const synced = await this.stateRepository.syncPluginMetadata({
            name,
            version: entry.plugin.version,
            description: entry.plugin.description,
            defaultEnabled: entry.plugin.defaultEnabled,
            isProtected: Boolean(entry.plugin.protected),
            defaultConfig: entry.plugin.defaultConfig,
          });
          entry.config = { ...entry.plugin.defaultConfig, ...synced.config };
          shouldEnable = entry.plugin.protected ? true : synced.enabled;
        } catch (error) {
          entry.logger.warn(
            { err: error },
            'Failed to sync plugin state with repository; using local defaults',
          );
        }
      }

      if (shouldEnable) {
        await this.enablePluginInternal(name, false);
      }
    }
  }

  async shutdownAll(): Promise<void> {
    for (const [name, entry] of this.plugins.entries()) {
      if (entry.state !== 'enabled') {
        continue;
      }

      this.registry.unregisterByOwner(name);
      try {
        if (entry.plugin.shutdown) {
          await entry.plugin.shutdown();
        }
        entry.state = 'disabled';
      } catch (error) {
        entry.state = 'error';
        entry.lastError = error instanceof Error ? error.message : String(error);
        entry.logger.error({ err: error }, 'Plugin shutdown failed during app shutdown');
      }
    }
  }

  listPlugins(): PluginInfo[] {
    return Array.from(this.plugins.values()).map((entry) => ({
      name: entry.plugin.name,
      version: entry.plugin.version,
      description: entry.plugin.description,
      state: entry.state,
      protected: Boolean(entry.plugin.protected),
      commands: entry.plugin.commands.map((cmd) => cmd.name),
      dependencies: [...(entry.plugin.dependencies ?? [])],
      lastError: entry.lastError,
    }));
  }

  async enablePlugin(name: string): Promise<PluginToggleResult> {
    return this.enablePluginInternal(name, true);
  }

  private async enablePluginInternal(name: string, persist: boolean): Promise<PluginToggleResult> {
    const normalizedName = name.trim().toLowerCase();
    const entry = this.plugins.get(normalizedName);
    if (!entry) {
      return { ok: false, message: `Plugin "${normalizedName}" not found.` };
    }

    if (entry.state === 'enabled') {
      return { ok: true, message: `Plugin "${normalizedName}" is already enabled.` };
    }

    for (const rawDep of entry.plugin.dependencies ?? []) {
      const depName = rawDep.trim().toLowerCase();
      const depEntry = this.plugins.get(depName);
      if (!depEntry || depEntry.state !== 'enabled') {
        const reason = `Missing or disabled dependency "${depName}"`;
        entry.state = 'error';
        entry.lastError = reason;
        entry.logger.error({ dependency: depName }, reason);
        return { ok: false, message: `Cannot enable "${normalizedName}": ${reason}.` };
      }
    }

    try {
      for (const command of entry.plugin.commands) {
        this.registry.register(command, normalizedName);
      }

      if (entry.plugin.init) {
        const ctx: PluginContext = {
          pluginName: normalizedName,
          config: entry.config,
          logger: entry.logger,
        };
        await entry.plugin.init(ctx);
      }

      entry.state = 'enabled';
      entry.lastError = null;

      if (persist && this.stateRepository) {
        try {
          await this.stateRepository.setPluginEnabled(normalizedName, true);
        } catch (error) {
          entry.logger.warn({ err: error }, 'Failed to persist plugin enable state');
        }
      }

      entry.logger.info({ version: entry.plugin.version }, 'Plugin enabled');
      return { ok: true, message: `Plugin "${normalizedName}" enabled.` };
    } catch (error) {
      this.registry.unregisterByOwner(normalizedName);
      const errorMessage = error instanceof Error ? error.message : String(error);
      entry.state = 'error';
      entry.lastError = errorMessage;
      entry.logger.error({ err: error }, 'Plugin initialization failed');
      return {
        ok: false,
        message: `Failed to enable "${normalizedName}": ${errorMessage}`,
      };
    }
  }

  async disablePlugin(name: string): Promise<PluginToggleResult> {
    const normalizedName = name.trim().toLowerCase();
    const entry = this.plugins.get(normalizedName);
    if (!entry) {
      return { ok: false, message: `Plugin "${normalizedName}" not found.` };
    }

    if (entry.plugin.protected) {
      return {
        ok: false,
        message: `Plugin "${normalizedName}" is protected and cannot be disabled.`,
      };
    }

    if (entry.state === 'disabled') {
      return { ok: true, message: `Plugin "${normalizedName}" is already disabled.` };
    }

    this.registry.unregisterByOwner(normalizedName);

    try {
      if (entry.plugin.shutdown) {
        await entry.plugin.shutdown();
      }
      entry.state = 'disabled';
      entry.lastError = null;

      if (this.stateRepository) {
        try {
          await this.stateRepository.setPluginEnabled(normalizedName, false);
        } catch (error) {
          entry.logger.warn({ err: error }, 'Failed to persist plugin disable state');
        }
      }

      entry.logger.info({}, 'Plugin disabled');
      return { ok: true, message: `Plugin "${normalizedName}" disabled.` };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      entry.state = 'error';
      entry.lastError = errorMessage;
      entry.logger.error({ err: error }, 'Plugin shutdown failed');
      return {
        ok: false,
        message: `Plugin "${normalizedName}" commands removed, but shutdown failed: ${errorMessage}`,
      };
    }
  }
}
