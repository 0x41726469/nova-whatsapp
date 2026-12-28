import type { Middleware } from '../core/types.js';
import { BoundedCache } from '../utils/bounded-cache.js';

export const loggingMiddleware: Middleware = async (ctx, next) => {
  const startedAt = Date.now();
  ctx.logger.info(
    {
      command: ctx.handler.name,
      ownerKey: ctx.ownerKey,
      chatId: ctx.message.chatId,
      senderId: ctx.message.senderId,
      isGroup: ctx.message.isGroup,
      isOwner: ctx.isOwner,
    },
    'Command received',
  );

  await next();

  ctx.logger.debug(
    {
      command: ctx.handler.name,
      durationMs: Date.now() - startedAt,
    },
    'Command pipeline finished',
  );
};

export interface CooldownMiddlewareOptions {
  defaultCooldownMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Per-sender, per-command cooldown middleware. Owners bypass cooldowns by default.
 */
export function createCooldownMiddleware(options: CooldownMiddlewareOptions = {}): Middleware {
  const defaultCooldownMs = options.defaultCooldownMs ?? 1500;
  const cache = new BoundedCache<string, number>(options.maxEntries ?? 1000);
  const now = options.now ?? (() => Date.now());

  return async (ctx, next) => {
    if (ctx.isOwner) {
      await next();
      return;
    }

    const cooldownMs = ctx.handler.cooldownMs ?? defaultCooldownMs;
    if (cooldownMs <= 0) {
      await next();
      return;
    }

    const key = `${ctx.handler.name.toLowerCase()}:${ctx.message.senderId}`;
    const currentTime = now();
    const lastUsedAt = cache.get(key);

    if (lastUsedAt !== undefined) {
      const elapsed = currentTime - lastUsedAt;
      if (elapsed < cooldownMs) {
        const remainingSec = Math.ceil((cooldownMs - elapsed) / 1000);
        await ctx.reply(`Please wait ${remainingSec}s before using !${ctx.handler.name} again.`);
        return;
      }
    }

    cache.set(key, currentTime);
    await next();
  };
}

export const permissionMiddleware: Middleware = async (ctx, next) => {
  const requiresOwner = ctx.handler.permission === 'owner' || ctx.handler.ownerOnly === true;
  if (requiresOwner && !ctx.isOwner) {
    ctx.logger.warn(
      {
        command: ctx.handler.name,
        senderId: ctx.message.senderId,
        chatId: ctx.message.chatId,
      },
      'Unauthorized owner-only command attempt',
    );
    await ctx.reply('Access denied. This command is restricted to the bot owner.');
    return;
  }

  if (ctx.handler.groupOnly && !ctx.message.isGroup) {
    await ctx.reply('This command can only be used in group chats.');
    return;
  }

  if (ctx.handler.privateOnly && ctx.message.isGroup) {
    await ctx.reply('This command can only be used in private chats.');
    return;
  }

  await next();
};
