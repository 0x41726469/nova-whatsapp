import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type { CommandLogger, Plugin } from '../src/core/types.js';

function createSpyLogger(): CommandLogger & { childPlugins: string[] } {
  const childPlugins: string[] = [];
  return {
    childPlugins,
    info() {},
    warn() {},
    error() {},
    debug() {},
    child(bindings) {
      if (typeof bindings.plugin === 'string') {
        childPlugins.push(bindings.plugin);
      }
      return this;
    },
  };
}

describe('PluginManager', () => {
  it('initializes enabled plugins, isolates init errors, and creates per-plugin loggers', async () => {
    const registry = new CommandRegistry();
    const logger = createSpyLogger();
    const manager = new PluginManager({ registry, logger });

    const healthyPlugin: Plugin = {
      name: 'healthy',
      version: '1.0.0',
      description: 'Healthy plugin',
      defaultEnabled: true,
      defaultConfig: {},
      commands: [
        {
          name: 'hello',
          description: 'Say hello',
          async execute() {},
        },
      ],
    };

    const brokenPlugin: Plugin = {
      name: 'broken',
      version: '1.0.0',
      description: 'Fails on init',
      defaultEnabled: true,
      defaultConfig: {},
      commands: [
        {
          name: 'failcmd',
          description: 'Should be rolled back',
          async execute() {},
        },
      ],
      init() {
        throw new Error('init boom');
      },
    };

    manager.registerMany([brokenPlugin, healthyPlugin]);
    await assert.doesNotReject(() => manager.initializeAll());

    const list = manager.listPlugins();
    const brokenInfo = list.find((p) => p.name === 'broken');
    const healthyInfo = list.find((p) => p.name === 'healthy');

    assert.equal(brokenInfo?.state, 'error');
    assert.equal(brokenInfo?.lastError, 'init boom');
    assert.equal(registry.resolve('failcmd'), undefined);

    assert.equal(healthyInfo?.state, 'enabled');
    assert.ok(registry.resolve('hello'));
    assert.deepEqual(logger.childPlugins, ['broken', 'healthy']);
  });

  it('supports runtime disable and enable toggles cleanly', async () => {
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSpyLogger() });

    let shutdownCalled = 0;
    let initCalled = 0;

    manager.register({
      name: 'toggleable',
      version: '1.0.0',
      description: 'Toggle test',
      defaultEnabled: true,
      defaultConfig: {},
      commands: [
        {
          name: 'demo',
          description: 'demo',
          async execute() {},
        },
      ],
      init() {
        initCalled += 1;
      },
      shutdown() {
        shutdownCalled += 1;
      },
    });

    await manager.initializeAll();
    assert.equal(initCalled, 1);
    assert.ok(registry.resolve('demo'));

    const disableRes = await manager.disablePlugin('toggleable');
    assert.equal(disableRes.ok, true);
    assert.equal(shutdownCalled, 1);
    assert.equal(registry.resolve('demo'), undefined);

    const enableRes = await manager.enablePlugin('toggleable');
    assert.equal(enableRes.ok, true);
    assert.equal(initCalled, 2);
    assert.ok(registry.resolve('demo'));
  });

  it('checks plugin dependencies and rejects command conflicts', async () => {
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'ping',
        description: 'core ping',
        async execute() {},
      },
      'core',
    );

    const manager = new PluginManager({ registry, logger: createSpyLogger() });

    manager.register({
      name: 'dependent',
      version: '1.0.0',
      description: 'Needs base',
      defaultEnabled: false,
      defaultConfig: {},
      dependencies: ['base'],
      commands: [],
    });

    manager.register({
      name: 'conflict',
      version: '1.0.0',
      description: 'Conflicts with core ping',
      defaultEnabled: false,
      defaultConfig: {},
      commands: [
        {
          name: 'ping',
          description: 'duplicate',
          async execute() {},
        },
      ],
    });

    const depRes = await manager.enablePlugin('dependent');
    assert.equal(depRes.ok, false);
    assert.match(depRes.message, /dependency "base"/);

    const conflictRes = await manager.enablePlugin('conflict');
    assert.equal(conflictRes.ok, false);
    assert.match(conflictRes.message, /already registered/);
  });
});
