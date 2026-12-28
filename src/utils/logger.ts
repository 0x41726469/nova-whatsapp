import pino, { type Logger as PinoLogger } from 'pino';
import { globalLogBuffer, redactSecrets, type LogLevelName } from './log-buffer.js';

export type AppLogger = PinoLogger;

const PINO_LEVEL_NUM_TO_NAME: Record<number, LogLevelName> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

/**
 * Creates the root Pino structured logger with redaction and ring-buffer capture.
 */
export function createLogger(level: string, isDevelopment: boolean): AppLogger {
  const hooks: pino.LoggerOptions['hooks'] = {
    logMethod(inputArgs, method, levelNum) {
      const levelName = PINO_LEVEL_NUM_TO_NAME[levelNum] ?? 'info';
      let scope = 'app';
      const parts: string[] = [];

      for (const arg of inputArgs) {
        if (typeof arg === 'string') {
          parts.push(arg);
        } else if (arg && typeof arg === 'object') {
          const obj = arg as Record<string, unknown>;
          if (typeof obj.module === 'string') {
            scope = obj.module;
          } else if (typeof obj.plugin === 'string') {
            scope = `plugin:${obj.plugin}`;
          }
          if (obj.err instanceof Error) {
            parts.push(obj.err.message);
          }
        }
      }

      const rawMessage = parts.join(' | ').trim() || '(structured log)';
      globalLogBuffer.push({
        timestamp: new Date().toISOString(),
        level: levelName,
        scope,
        message: redactSecrets(rawMessage),
      });

      method.apply(this, inputArgs);
    },
  };

  if (isDevelopment) {
    return pino({
      level,
      hooks,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:yyyy-mm-dd HH:MM:ss',
          ignore: 'pid,hostname',
        },
      },
    });
  }

  return pino({ level, hooks });
}
