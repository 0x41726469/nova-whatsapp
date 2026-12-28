import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadEnvConfig } from '../src/config/env.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type {
  PluginStateRepository,
  UsageLogRepository,
  UserRepository,
} from '../src/core/repositories.js';
import type { CommandLogger, MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import { systemPlugin } from '../src/plugins/system/index.js';

function createNoopLogger(): CommandLogger {
  return {
    info() {},
    warn() {},
    error() {},
    debug() {},
    child() {
      return this;
    },
  };
}

function createMockGateway(replies: string[]): MessagingGateway {
  return {
    async start() {},
    async stop() {},
    async sendText(_chatId, text) {
      replies.push(text);
      return 'sent-id';
    },
    onMessage() {},
    getStatus() {
      return {
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: 'bot@s.whatsapp.net',
      };
    },
  };
}

function makeMessage(text: string): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2)}`,
    chatId: '628111111111@s.whatsapp.net',
    senderId: '628111111111@s.whatsapp.net',
    senderPhoneNumber: '628111111111',
    senderLid: null,
    senderName: 'Tester',
    text,
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
  };
}

describe('Phase 3 — Env & Supabase Integration', () => {
  it('validates SUPABASE_ENABLED=false without credentials and fails fast when true without valid config', () => {
    const disabledCfg = loadEnvConfig({ SUPABASE_ENABLED: 'false' });
    assert.equal(disabledCfg.SUPABASE_ENABLED, false);

    assert.throws(
      () => loadEnvConfig({ SUPABASE_ENABLED: 'true', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '' }),
      /SUPABASE_URL/,
    );
    assert.throws(
      () =>
        loadEnvConfig({
          SUPABASE_ENABLED: 'true',
          SUPABASE_URL: 'not-a-url',
          SUPABASE_SECRET_KEY: 'sb_secret_test',
        }),
      /valid URL/,
    );

    const enabledCfg = loadEnvConfig({
      SUPABASE_ENABLED: 'true',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_test_key',
    });
    assert.equal(enabledCfg.SUPABASE_ENABLED, true);
    assert.equal(enabledCfg.SUPABASE_URL, 'https://example.supabase.co');
  });

  it('protects system plugin from being disabled', async () => {
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createNoopLogger() });

    manager.register(systemPlugin);
    await manager.initializeAll();

    const result = await manager.disablePlugin('system');
    assert.equal(result.ok, false);
    assert.match(result.message, /protected/i);
    assert.ok(registry.resolve('plugins'));
  });

  it('syncs plugin state with repository on startup and toggle', async () => {
    const persistedEnabled = new Map<string, boolean>([
      ['notes', false],
      ['system', false], // Even if DB says false, protected system plugin must stay enabled
    ]);
    const setCalls: Array<{ name: string; enabled: boolean }> = [];

    const mockRepo: PluginStateRepository = {
      async syncPluginMetadata(input) {
        return {
          name: input.name,
          version: input.version,
          description: input.description,
          enabled: persistedEnabled.get(input.name) ?? input.defaultEnabled,
          isProtected: input.isProtected,
          config: input.defaultConfig,
        };
      },
      async setPluginEnabled(name, enabled) {
        setCalls.push({ name, enabled });
        persistedEnabled.set(name, enabled);
      },
      async getPluginConfig() {
        return null;
      },
      async setPluginConfig() {},
    };

    const registry = new CommandRegistry();
    const manager = new PluginManager({
      registry,
      logger: createNoopLogger(),
      stateRepository: mockRepo,
    });

    manager.register(systemPlugin);
    manager.register({
      name: 'notes',
      version: '1.0.0',
      description: 'Test plugin',
      defaultEnabled: true,
      defaultConfig: {},
      commands: [{ name: 'note', description: 'note', async execute() {} }],
    });

    await manager.initializeAll();

    const list = manager.listPlugins();
    assert.equal(list.find((p) => p.name === 'system')?.state, 'enabled');
    assert.equal(list.find((p) => p.name === 'notes')?.state, 'disabled');

    await manager.enablePlugin('notes');
    assert.deepEqual(setCalls[0], { name: 'notes', enabled: true });

    await manager.disablePlugin('notes');
    assert.deepEqual(setCalls[1], { name: 'notes', enabled: false });
  });

  it('isolates DB write failures so commands still reply to WhatsApp', async () => {
    const replies: string[] = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'ping',
        description: 'ping',
        async execute(ctx) {
          await ctx.reply('Pong!');
        },
      },
      'core',
    );

    const failingUsers: UserRepository = {
      async upsertMinimalUser() {
        throw new Error('DB connection refused');
      },
      async findByIdentity() {
        return null;
      },
    };

    const failingUsageLogs: UsageLogRepository = {
      async recordCommandUsage() {
        throw new Error('DB write timeout');
      },
    };

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: createMockGateway(replies),
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      userRepository: failingUsers,
      usageLogRepository: failingUsageLogs,
      logger: createNoopLogger(),
    });

    await assert.doesNotReject(() => handler.handle(makeMessage('!ping')));
    assert.deepEqual(replies, ['Pong!']);
  });

  it('provides working in-memory fallback repositories when Supabase is disabled', async () => {
    const repos = createInMemoryRepositories();
    assert.equal(repos.health.getStatus(), 'disabled');
    assert.equal(await repos.health.ping(), 'disabled');

    await repos.config.set('app.name', 'NOVA');
    assert.equal(await repos.config.get('app.name'), 'NOVA');

    const user = await repos.users.upsertMinimalUser({
      phoneNumber: '6281234567890',
      lid: null,
      displayName: 'Owner',
      role: 'owner',
    });
    assert.ok(user?.id);

    await repos.usageLogs.recordCommandUsage({
      userId: user.id,
      commandName: 'ping',
      pluginName: 'core',
      chatId: '6281234567890@s.whatsapp.net',
      isGroup: false,
      success: true,
      durationMs: 5,
    });
  });
});
