import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCommand } from '../src/core/command-parser.js';

describe('parseCommand', () => {
  it('parses a simple prefixed command', () => {
    const result = parseCommand('!ping', '!');
    assert.deepEqual(result, {
      prefix: '!',
      name: 'ping',
      args: [],
      rawArgs: '',
    });
  });

  it('lowercases command name and preserves arguments', () => {
    const result = parseCommand('!StAtUs   verbose   check ', '!');
    assert.deepEqual(result, {
      prefix: '!',
      name: 'status',
      args: ['verbose', 'check'],
      rawArgs: 'verbose   check',
    });
  });

  it('trims leading whitespace before prefix', () => {
    const result = parseCommand('   !p', '!');
    assert.deepEqual(result, {
      prefix: '!',
      name: 'p',
      args: [],
      rawArgs: '',
    });
  });

  it('returns null for non-command text', () => {
    assert.equal(parseCommand('ping', '!'), null);
    assert.equal(parseCommand('hello !ping', '!'), null);
    assert.equal(parseCommand('', '!'), null);
  });

  it('returns null for bare prefix or space after prefix', () => {
    assert.equal(parseCommand('!', '!'), null);
    assert.equal(parseCommand('! ping', '!'), null);
  });

  it('supports custom prefixes', () => {
    const result = parseCommand('/ping test', '/');
    assert.deepEqual(result, {
      prefix: '/',
      name: 'ping',
      args: ['test'],
      rawArgs: 'test',
    });
  });
});
