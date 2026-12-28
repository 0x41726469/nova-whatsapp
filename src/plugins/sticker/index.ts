import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { Sticker, StickerTypes } from 'wa-sticker-formatter';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import {
  assertPathInsideDir,
  isMediaBinaryAvailable,
  runFfmpeg,
  withTempDir,
} from '../../utils/media-runner.js';

export const MAX_STICKER_INPUT_BYTES = 10 * 1024 * 1024;
export const MAX_STICKER_OUTPUT_BYTES = 100 * 1024;
export const MAX_ANIMATED_STICKER_INPUT_BYTES = 25 * 1024 * 1024;
export const MAX_ANIMATED_STICKER_OUTPUT_BYTES = 1024 * 1024;
export const MAX_ANIMATED_STICKER_DURATION_SEC = 7;

const STICKER_QUALITY_STEPS = [80, 65, 50, 35, 25, 15] as const;
const EXIF_OVERHEAD_RESERVE_BYTES = 512;
const inFlightStickerUsers = new Set<string>();

export interface StickerExifOptions {
  packName?: string;
  author?: string;
}

async function embedStickerExif(
  webpBuffer: Buffer,
  options: StickerExifOptions = {},
): Promise<Buffer> {
  const pack = options.packName?.trim() || 'NOVA';
  const author = options.author?.trim() || 'nova-bot';
  const sticker = new Sticker(webpBuffer, {
    pack,
    author,
    type: StickerTypes.DEFAULT,
    quality: 100,
  });
  return sticker.toBuffer();
}

/**
 * Converts a static image buffer into a 512x512 WebP sticker <= 100 KB with EXIF metadata.
 */
export async function convertImageToWebpSticker(
  inputBuffer: Buffer,
  options: StickerExifOptions = {},
): Promise<Buffer> {
  if (inputBuffer.byteLength === 0) {
    throw new Error('Image buffer is empty');
  }
  if (inputBuffer.byteLength > MAX_STICKER_INPUT_BYTES) {
    throw new Error('Image exceeds maximum allowed size of 10 MB');
  }

  const sharpTargetBytes = MAX_STICKER_OUTPUT_BYTES - EXIF_OVERHEAD_RESERVE_BYTES;

  for (const quality of STICKER_QUALITY_STEPS) {
    const webp = await sharp(inputBuffer)
      .rotate()
      .resize(512, 512, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .webp({ quality, effort: 6 })
      .toBuffer();

    if (webp.byteLength <= sharpTargetBytes) {
      const withExif = await embedStickerExif(webp, options);
      if (withExif.byteLength <= MAX_STICKER_OUTPUT_BYTES) {
        return withExif;
      }
    }
  }

  throw new Error(
    'Image is too complex/large to compress into a static WhatsApp sticker (<= 100 KB). Please try a simpler or smaller image.',
  );
}

/**
 * Converts a short video/GIF buffer into an animated 512x512 WebP sticker <= 1 MB (max 7s).
 */
export async function convertVideoToAnimatedSticker(
  inputBuffer: Buffer,
  options: StickerExifOptions = {},
): Promise<Buffer> {
  if (inputBuffer.byteLength === 0) {
    throw new Error('Video buffer is empty');
  }
  if (inputBuffer.byteLength > MAX_ANIMATED_STICKER_INPUT_BYTES) {
    throw new Error('Video exceeds maximum allowed size of 25 MB');
  }

  return withTempDir('nova-asticker-', async (dir) => {
    const inputPath = assertPathInsideDir(join(dir, 'input.mp4'), dir);
    const outputPath = assertPathInsideDir(join(dir, 'output.webp'), dir);
    await writeFile(inputPath, inputBuffer);

    const attempts = [
      { fps: 12, quality: 50 },
      { fps: 10, quality: 30 },
    ] as const;

    for (const attempt of attempts) {
      await runFfmpeg([
        '-y',
        '-i',
        inputPath,
        '-t',
        String(MAX_ANIMATED_STICKER_DURATION_SEC),
        '-vf',
        `fps=${attempt.fps},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1`,
        '-vcodec',
        'libwebp',
        '-loop',
        '0',
        '-preset',
        'default',
        '-an',
        '-vsync',
        '0',
        '-q:v',
        String(attempt.quality),
        outputPath,
      ]);

      const rawWebp = await readFile(outputPath);
      if (rawWebp.byteLength <= MAX_ANIMATED_STICKER_OUTPUT_BYTES - EXIF_OVERHEAD_RESERVE_BYTES) {
        const withExif = await embedStickerExif(rawWebp, options);
        if (withExif.byteLength <= MAX_ANIMATED_STICKER_OUTPUT_BYTES) {
          return withExif;
        }
      }
    }

    throw new Error('Animated sticker exceeds 1 MB limit even after compression. Try a shorter clip.');
  });
}

export interface StickerToMediaResult {
  kind: 'image' | 'video' | 'document';
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  isAnimated: boolean;
}

/**
 * Converts a WebP sticker back to PNG (static) or MP4/GIF (animated).
 */
export async function convertStickerToMedia(webpBuffer: Buffer): Promise<StickerToMediaResult> {
  if (webpBuffer.byteLength === 0) {
    throw new Error('Sticker buffer is empty');
  }

  const meta = await sharp(webpBuffer).metadata();
  const isAnimated = (meta.pages ?? 1) > 1;

  if (!isAnimated) {
    const png = await sharp(webpBuffer).png().toBuffer();
    return {
      kind: 'image',
      buffer: png,
      mimeType: 'image/png',
      fileName: 'sticker.png',
      isAnimated: false,
    };
  }

  const gifBuffer = await sharp(webpBuffer, { animated: true }).gif().toBuffer();

  if (isMediaBinaryAvailable('ffmpeg')) {
    const mp4Buffer = await withTempDir('nova-toimg-', async (dir) => {
      const gifPath = assertPathInsideDir(join(dir, 'in.gif'), dir);
      const mp4Path = assertPathInsideDir(join(dir, 'out.mp4'), dir);
      await writeFile(gifPath, gifBuffer);
      await runFfmpeg([
        '-y',
        '-i',
        gifPath,
        '-movflags',
        '+faststart',
        '-pix_fmt',
        'yuv420p',
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        mp4Path,
      ]);
      return readFile(mp4Path);
    });

    return {
      kind: 'video',
      buffer: mp4Buffer,
      mimeType: 'video/mp4',
      fileName: 'sticker.mp4',
      isAnimated: true,
    };
  }

  return {
    kind: 'document',
    buffer: gifBuffer,
    mimeType: 'image/gif',
    fileName: 'sticker.gif',
    isAnimated: true,
  };
}

async function ensureCallerUserId(ctx: CommandContext): Promise<string | null> {
  if (ctx.userId) {
    return ctx.userId;
  }
  if (!ctx.userRepository) {
    return null;
  }
  const user = await ctx.userRepository.upsertMinimalUser({
    phoneNumber: ctx.message.senderPhoneNumber,
    lid: ctx.message.senderLid,
    displayName: ctx.message.senderName,
    role: ctx.isOwner ? 'owner' : 'user',
  });
  return user?.id ?? null;
}

async function getUserStickerExif(ctx: CommandContext): Promise<StickerExifOptions> {
  const fallback: StickerExifOptions = { packName: ctx.botName, author: 'nova-bot' };
  const userId = await ensureCallerUserId(ctx).catch(() => null);
  if (!userId || !ctx.userPreferenceRepository) {
    return fallback;
  }
  try {
    const pref = await ctx.userPreferenceRepository.getStickerPackPreference(userId);
    return pref ?? fallback;
  } catch {
    return fallback;
  }
}

const stickerCommand: CommandHandler = {
  name: 'sticker',
  aliases: ['s'],
  description: 'Convert an image, GIF, or short video into a WhatsApp sticker with EXIF pack metadata',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.gateway.sendSticker) {
      await ctx.reply('Sticker sending is not supported by this gateway.');
      return;
    }

    if (inFlightStickerUsers.has(ctx.message.senderId)) {
      await ctx.reply('Please wait for your previous sticker conversion to finish.');
      return;
    }

    inFlightStickerUsers.add(ctx.message.senderId);
    try {
      const exif = await getUserStickerExif(ctx);

      if (ctx.message.downloadMedia) {
        const media = await ctx.message.downloadMedia();
        if (media.kind === 'image') {
          const stickerBuf = await convertImageToWebpSticker(media.buffer, exif);
          await ctx.gateway.sendSticker(ctx.message.chatId, stickerBuf, ctx.message.id);
          return;
        }
        if (media.kind === 'video') {
          const stickerBuf = await convertVideoToAnimatedSticker(media.buffer, exif);
          await ctx.gateway.sendSticker(ctx.message.chatId, stickerBuf, ctx.message.id);
          return;
        }
      } else if (ctx.message.downloadImage) {
        const imgBuf = await ctx.message.downloadImage();
        const stickerBuf = await convertImageToWebpSticker(imgBuf, exif);
        await ctx.gateway.sendSticker(ctx.message.chatId, stickerBuf, ctx.message.id);
        return;
      }

      await ctx.reply(
        `Send an image/GIF/short video with caption ${ctx.command.prefix}sticker, or reply to one with ${ctx.command.prefix}sticker.`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Failed to create sticker: ${message}`);
    } finally {
      inFlightStickerUsers.delete(ctx.message.senderId);
    }
  },
};

const toImgCommand: CommandHandler = {
  name: 'toimg',
  aliases: ['unstick'],
  description: 'Convert a quoted sticker back to PNG (static) or MP4/GIF (animated)',
  permission: 'public',
  cooldownMs: 4000,
  async execute(ctx) {
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Reply to a sticker with ${ctx.command.prefix}toimg.`);
      return;
    }

    try {
      const media = await ctx.message.downloadMedia();
      if (media.kind !== 'sticker') {
        await ctx.reply(`Please reply to a sticker with ${ctx.command.prefix}toimg.`);
        return;
      }

      const converted = await convertStickerToMedia(media.buffer);
      if (converted.kind === 'image' && ctx.gateway.sendImage) {
        await ctx.gateway.sendImage(ctx.message.chatId, converted.buffer, {
          replyToMessageId: ctx.message.id,
        });
        return;
      }
      if (converted.kind === 'video' && ctx.gateway.sendVideo) {
        await ctx.gateway.sendVideo(ctx.message.chatId, converted.buffer, {
          gifPlayback: true,
          replyToMessageId: ctx.message.id,
        });
        return;
      }
      if (ctx.gateway.sendDocument) {
        await ctx.gateway.sendDocument(ctx.message.chatId, converted.buffer, {
          mimetype: converted.mimeType,
          fileName: converted.fileName,
          replyToMessageId: ctx.message.id,
        });
        return;
      }
      await ctx.reply('Gateway does not support sending converted media.');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Failed to convert sticker: ${message}`);
    }
  },
};

const packCommand: CommandHandler = {
  name: 'pack',
  description: 'Manage your sticker EXIF pack/author and saved sticker pack metadata',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const userId = await ensureCallerUserId(ctx);
    if (!userId) {
      await ctx.reply('User storage is unavailable.');
      return;
    }

    const [subRaw, ...rest] = ctx.command.args;
    const sub = subRaw?.toLowerCase();

    if (!sub) {
      const exif = await getUserStickerExif(ctx);
      const packs = ctx.stickerPackRepository
        ? await ctx.stickerPackRepository.listPacks(userId)
        : [];
      const lines = [
        '*Sticker Pack Settings*',
        `- Active Pack: *${exif.packName}*`,
        `- Active Author: *${exif.author}*`,
        `- Saved Packs: ${packs.length}`,
        '',
        'Usage:',
        `- ${ctx.command.prefix}pack set <name> | <author>`,
        `- ${ctx.command.prefix}pack reset`,
        `- ${ctx.command.prefix}pack add <pack_name> (reply to sticker)`,
        `- ${ctx.command.prefix}pack list`,
        `- ${ctx.command.prefix}pack info <pack_name>`,
        `- ${ctx.command.prefix}pack remove <pack_name>`,
      ];
      await ctx.reply(lines.join('\n'));
      return;
    }

    if (sub === 'set') {
      if (!ctx.userPreferenceRepository) {
        await ctx.reply('Preference storage is unavailable.');
        return;
      }
      const raw = rest.join(' ').trim();
      const [packPart, authorPart] = raw.split('|').map((s) => s.trim());
      if (!packPart) {
        await ctx.reply(`Usage: ${ctx.command.prefix}pack set <pack_name> | <author>`);
        return;
      }
      const packName = packPart.slice(0, 40);
      const author = (authorPart || 'nova-bot').slice(0, 40);
      await ctx.userPreferenceRepository.setStickerPackPreference(userId, { packName, author });
      await ctx.reply(`Sticker EXIF updated: *${packName}* by *${author}*.`);
      return;
    }

    if (sub === 'reset') {
      if (ctx.userPreferenceRepository) {
        await ctx.userPreferenceRepository.setStickerPackPreference(userId, null);
      }
      await ctx.reply(`Sticker EXIF reset to default (*${ctx.botName}* / *nova-bot*).`);
      return;
    }

    if (!ctx.stickerPackRepository) {
      await ctx.reply('Sticker pack repository is unavailable.');
      return;
    }

    if (sub === 'list') {
      const packs = await ctx.stickerPackRepository.listPacks(userId);
      if (packs.length === 0) {
        await ctx.reply('You have no saved sticker packs yet.');
        return;
      }
      const lines = [
        '*Your Sticker Packs*',
        ...packs.map((p) => `- *${p.name}* (${p.entries.length} stickers) by ${p.author}`),
      ];
      await ctx.reply(lines.join('\n'));
      return;
    }

    const packName = rest.join(' ').trim();
    if (!packName) {
      await ctx.reply(`Please specify a pack name: ${ctx.command.prefix}pack ${sub} <pack_name>`);
      return;
    }

    if (sub === 'add') {
      if (!ctx.message.downloadMedia) {
        await ctx.reply(`Reply to a sticker with ${ctx.command.prefix}pack add <pack_name>.`);
        return;
      }
      const media = await ctx.message.downloadMedia();
      if (media.kind !== 'sticker') {
        await ctx.reply(`Please reply to a sticker with ${ctx.command.prefix}pack add <pack_name>.`);
        return;
      }
      const hash = createHash('sha256').update(media.buffer).digest('hex').slice(0, 16);
      const exif = await getUserStickerExif(ctx);
      const updated = await ctx.stickerPackRepository.addEntryToPack({
        userId,
        name: packName.slice(0, 40),
        author: exif.author ?? 'nova-bot',
        entry: {
          hash,
          isAnimated: Boolean(media.isAnimated),
          addedAt: new Date().toISOString(),
        },
      });
      await ctx.reply(
        `Added sticker \`${hash}\` to pack *${updated.name}* (${updated.entries.length} total).`,
      );
      return;
    }

    if (sub === 'info') {
      const pack = await ctx.stickerPackRepository.getPack(userId, packName);
      if (!pack) {
        await ctx.reply(`Pack "${packName}" not found.`);
        return;
      }
      const lines = [
        `*Pack: ${pack.name}*`,
        `- Author: ${pack.author}`,
        `- Stickers: ${pack.entries.length}`,
        ...pack.entries
          .slice(-10)
          .map((e, idx) => `${idx + 1}. \`${e.hash}\` (${e.isAnimated ? 'animated' : 'static'})`),
      ];
      await ctx.reply(lines.join('\n'));
      return;
    }

    if (sub === 'remove') {
      const removed = await ctx.stickerPackRepository.removePack(userId, packName);
      await ctx.reply(
        removed ? `Pack "${packName}" removed.` : `Pack "${packName}" not found.`,
      );
      return;
    }

    await ctx.reply(`Unknown subcommand "${sub}". Use ${ctx.command.prefix}pack for usage.`);
  },
};

export const stickerPlugin: Plugin = {
  name: 'sticker',
  version: '2.0.0',
  description: 'Sticker Pro: static & animated stickers with EXIF, !toimg, and !pack manager',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [stickerCommand, toImgCommand, packCommand],
};

export default stickerPlugin;
