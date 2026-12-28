import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import type { CommandHandler } from '../src/core/types.js';

function makeCommand(name: string, aliases: string[] = []): CommandHandler {
  return {
    name,
    aliases,
    description: `${name} command`,
    async execute() {},
  };
}

describe('CommandRegistry', () => {
  it('registers and resolves commands and aliases case-insensitively', () => {
    const registry = new CommandRegistry();
    const ping = makeCommand('Ping', ['P', 'pong']);
    registry.register(ping, 'core');

    assert.equal(registry.resolve('ping')?.handler, ping);
    assert.equal(registry.resolve('P')?.handler, ping);
    assert.equal(registry.resolve('PONG')?.ownerKey, 'core');
    assert.equal(registry.list().length, 1);
  });

  it('rejects duplicate command names and aliases', () => {
    const registry = new CommandRegistry();
    registry.register(makeCommand('ping', ['p']), 'core');

    assert.throws(() => registry.register(makeCommand('ping'), 'plugin-a'), /already registered/);
    assert.throws(() => registry.register(makeCommand('other', ['p']), 'plugin-a'), /already registered/);
    assert.throws(() => registry.register(makeCommand('dup', ['x', 'x']), 'plugin-a'), /duplicate alias/);
  });

  it('unregisters only commands belonging to a specific owner', () => {
    const registry = new CommandRegistry();
    registry.register(makeCommand('ping', ['p']), 'core');
    registry.register(makeCommand('hello', ['hi']), 'greeter');

    const removed = registry.unregisterByOwner('greeter');
    assert.equal(removed, 1);
    assert.equal(registry.resolve('hello'), undefined);
    assert.equal(registry.resolve('hi'), undefined);
    assert.ok(registry.resolve('ping'));
  });
});
