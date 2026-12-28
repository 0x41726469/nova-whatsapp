import type { ParsedCommand } from './types.js';

/**
 * Parses a prefixed command string into command name, arguments, and raw arguments.
 * Returns null if the message is not a valid prefixed command.
 */
export function parseCommand(text: string, prefix: string): ParsedCommand | null {
  if (!prefix) {
    return null;
  }

  const trimmed = text.trim();
  if (!trimmed.startsWith(prefix)) {
    return null;
  }

  const withoutPrefix = trimmed.slice(prefix.length);
  if (withoutPrefix.length === 0 || /^\s/.test(withoutPrefix)) {
    return null;
  }

  const firstWhitespaceIndex = withoutPrefix.search(/\s/);
  const rawName =
    firstWhitespaceIndex === -1
      ? withoutPrefix
      : withoutPrefix.slice(0, firstWhitespaceIndex);

  const name = rawName.toLowerCase();
  if (!name) {
    return null;
  }

  const rawArgs =
    firstWhitespaceIndex === -1
      ? ''
      : withoutPrefix.slice(firstWhitespaceIndex + 1).trim();

  const args = rawArgs.length > 0 ? rawArgs.split(/\s+/) : [];

  return {
    prefix,
    name,
    args,
    rawArgs,
  };
}
