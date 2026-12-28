import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import ExifReader from 'exifreader';
import sharp from 'sharp';
import type { CommandHandler, Plugin } from '../../core/types.js';
import {
  assertPathInsideDir,
  runFfmpeg,
  runFfprobe,
  withTempDir,
} from '../../utils/media-runner.js';
import { trackJob } from '../../utils/runtime-metrics.js';

export const MAX_IMAGE_IO_BYTES = 10 * 1024 * 1024;
export const MAX_UPSCALE_DIMENSION = 4096;
export const MAX_AV_INPUT_BYTES = 25 * 1024 * 1024;
export const MAX_GIF_DURATION_SEC = 10;

const inFlightMediaUsers = new Set<string>();

export type ImageTargetFormat = 'png' | 'jpg' | 'jpeg' | 'webp' | 'avif' | 'tiff';

export async function convertImageFormat(
  inputBuffer: Buffer,
  targetFormat: ImageTargetFormat,
): Promise<{ buffer: Buffer; mimeType: string; extension: string }> {
  if (inputBuffer.byteLength === 0 || inputBuffer.byteLength > MAX_IMAGE_IO_BYTES) {
    throw new Error('Image must be between 1 byte and 10 MB.');
  }

  const pipeline = sharp(inputBuffer).rotate();
  let buffer: Buffer;
  let mimeType: string;
  let extension: string;

  switch (targetFormat) {
    case 'png':
      buffer = await pipeline.png().toBuffer();
      mimeType = 'image/png';
      extension = 'png';
      break;
    case 'jpg':
    case 'jpeg':
      buffer = await pipeline.jpeg({ quality: 90 }).toBuffer();
      mimeType = 'image/jpeg';
      extension = 'jpg';
      break;
    case 'webp':
      buffer = await pipeline.webp({ quality: 90 }).toBuffer();
      mimeType = 'image/webp';
      extension = 'webp';
      break;
    case 'avif':
      buffer = await pipeline.avif({ quality: 75 }).toBuffer();
      mimeType = 'image/avif';
      extension = 'avif';
      break;
    case 'tiff':
      buffer = await pipeline.tiff().toBuffer();
      mimeType = 'image/tiff';
      extension = 'tiff';
      break;
  }

  if (buffer.byteLength > MAX_IMAGE_IO_BYTES) {
    throw new Error('Converted image exceeds 10 MB output limit.');
  }

  return { buffer, mimeType, extension };
}

export async function upscaleImageLanczos3(
  inputBuffer: Buffer,
  factor: 2 | 4 = 2,
): Promise<{ buffer: Buffer; width: number; height: number }> {
  if (inputBuffer.byteLength === 0 || inputBuffer.byteLength > MAX_IMAGE_IO_BYTES) {
    throw new Error('Image must be between 1 byte and 10 MB.');
  }

  const meta = await sharp(inputBuffer).rotate().metadata();
  if (!meta.width || !meta.height) {
    throw new Error('Could not determine image dimensions.');
  }

  let targetWidth = meta.width * factor;
  let targetHeight = meta.height * factor;

  const maxSide = Math.max(targetWidth, targetHeight);
  if (maxSide > MAX_UPSCALE_DIMENSION) {
    const scale = MAX_UPSCALE_DIMENSION / maxSide;
    targetWidth = Math.max(1, Math.round(targetWidth * scale));
    targetHeight = Math.max(1, Math.round(targetHeight * scale));
  }

  const buffer = await sharp(inputBuffer)
    .rotate()
    .resize(targetWidth, targetHeight, {
      kernel: sharp.kernel.lanczos3,
      fit: 'fill',
    })
    .sharpen({ sigma: 0.8 })
    .png()
    .toBuffer();

  if (buffer.byteLength > MAX_IMAGE_IO_BYTES) {
    throw new Error('Upscaled image exceeds 10 MB limit. Try factor 2.');
  }

  return { buffer, width: targetWidth, height: targetHeight };
}

export interface ExifInspectionResult {
  format: string;
  width?: number;
  height?: number;
  camera?: string;
  lens?: string;
  dateTaken?: string;
  orientation?: string;
  hasGps: boolean;
  gpsSummary?: string;
  hasIccOrXmp: boolean;
}

function readTagDescription(
  tags: Record<string, { description?: unknown } | undefined>,
  key: string,
): string | undefined {
  const val = tags[key]?.description;
  if (typeof val === 'string' && val.trim()) {
    return val.trim().slice(0, 120);
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val);
  }
  return undefined;
}

/**
 * Safely inspects image metadata strictly from an in-memory Buffer (never URL/file path).
 */
export async function inspectImageExif(inputBuffer: Buffer): Promise<ExifInspectionResult> {
  if (inputBuffer.byteLength === 0 || inputBuffer.byteLength > MAX_IMAGE_IO_BYTES) {
    throw new Error('Image must be between 1 byte and 10 MB.');
  }

  const sharpMeta = await sharp(inputBuffer).metadata();
  const tags = ExifReader.load(inputBuffer, { expanded: false }) as Record<
    string,
    { description?: unknown } | undefined
  >;

  const make = readTagDescription(tags, 'Make');
  const model = readTagDescription(tags, 'Model');
  const camera = [make, model].filter(Boolean).join(' ') || undefined;
  const lens = readTagDescription(tags, 'LensModel');
  const dateTaken =
    readTagDescription(tags, 'DateTimeOriginal') ?? readTagDescription(tags, 'CreateDate');
  const orientation = readTagDescription(tags, 'Orientation');

  const lat = readTagDescription(tags, 'GPSLatitude');
  const lon = readTagDescription(tags, 'GPSLongitude');
  const hasGps = Boolean(lat || lon);
  const gpsSummary = hasGps ? [lat, lon].filter(Boolean).join(', ') : undefined;

  const hasIccOrXmp = Boolean(sharpMeta.icc || sharpMeta.xmp);

  return {
    format: sharpMeta.format ?? 'unknown',
    ...(sharpMeta.width !== undefined ? { width: sharpMeta.width } : {}),
    ...(sharpMeta.height !== undefined ? { height: sharpMeta.height } : {}),
    ...(camera ? { camera } : {}),
    ...(lens ? { lens } : {}),
    ...(dateTaken ? { dateTaken } : {}),
    ...(orientation ? { orientation } : {}),
    hasGps,
    ...(gpsSummary ? { gpsSummary } : {}),
    hasIccOrXmp,
  };
}

export function parseThumbnailDimensions(spec?: string): { width: number; height: number } {
  const normalized = (spec ?? '16:9').trim().toLowerCase();
  if (normalized === '16:9') return { width: 1280, height: 720 };
  if (normalized === '1:1') return { width: 1080, height: 1080 };
  if (normalized === '9:16') return { width: 720, height: 1280 };

  const match = /^(\d{2,4})x(\d{2,4})$/.exec(normalized);
  if (!match) {
    throw new Error('Invalid thumbnail spec. Use 16:9, 1:1, 9:16, or WxH (e.g. 1280x720).');
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 32 || height < 32 || width > 2560 || height > 2560) {
    throw new Error('Thumbnail dimensions must be between 32x32 and 2560x2560.');
  }
  return { width, height };
}

export async function generateThumbnail(
  inputBuffer: Buffer,
  spec?: string,
): Promise<{ buffer: Buffer; width: number; height: number }> {
  if (inputBuffer.byteLength === 0 || inputBuffer.byteLength > MAX_IMAGE_IO_BYTES) {
    throw new Error('Image must be between 1 byte and 10 MB.');
  }
  const { width, height } = parseThumbnailDimensions(spec);
  const buffer = await sharp(inputBuffer)
    .rotate()
    .resize(width, height, { fit: 'cover', position: 'centre' })
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer();

  return { buffer, width, height };
}

export type VideoFormat = 'mp4' | 'webm' | 'mov' | 'mkv';
export type AudioFormat = 'mp3' | 'ogg' | 'wav' | 'm4a' | 'opus';
export type CompressionPreset = 'low' | 'med' | 'high';

export async function convertVideoFormat(
  inputBuffer: Buffer,
  targetFormat: VideoFormat,
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  return withTempDir('nova-vconv-', async (dir) => {
    const inPath = assertPathInsideDir(join(dir, 'input.bin'), dir);
    const outPath = assertPathInsideDir(join(dir, `output.${targetFormat}`), dir);
    await writeFile(inPath, inputBuffer);

    const args =
      targetFormat === 'webm'
        ? ['-y', '-i', inPath, '-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-c:a', 'libopus', outPath]
        : [
            '-y',
            '-i',
            inPath,
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-preset',
            'fast',
            '-c:a',
            'aac',
            ...(targetFormat === 'mp4' || targetFormat === 'mov' ? ['-movflags', '+faststart'] : []),
            outPath,
          ];

    await runFfmpeg(args);
    const buffer = await readFile(outPath);
    const mimeMap: Record<VideoFormat, string> = {
      mp4: 'video/mp4',
      webm: 'video/webm',
      mov: 'video/quicktime',
      mkv: 'video/x-matroska',
    };
    return {
      buffer,
      mimeType: mimeMap[targetFormat],
      fileName: `converted.${targetFormat}`,
    };
  });
}

export async function compressVideo(
  inputBuffer: Buffer,
  preset: CompressionPreset = 'med',
): Promise<Buffer> {
  return withTempDir('nova-vcomp-', async (dir) => {
    const inPath = assertPathInsideDir(join(dir, 'input.bin'), dir);
    const outPath = assertPathInsideDir(join(dir, 'compressed.mp4'), dir);
    await writeFile(inPath, inputBuffer);

    const crfMap: Record<CompressionPreset, string> = {
      low: '24',
      med: '28',
      high: '33',
    };
    const scaleFilter =
      preset === 'high'
        ? 'scale=min(720\\,iw):-2:flags=lanczos'
        : 'scale=min(1280\\,iw):-2:flags=lanczos';

    await runFfmpeg([
      '-y',
      '-i',
      inPath,
      '-vf',
      scaleFilter,
      '-c:v',
      'libx264',
      '-crf',
      crfMap[preset],
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-movflags',
      '+faststart',
      outPath,
    ]);

    return readFile(outPath);
  });
}

export async function convertAudioFormat(
  inputBuffer: Buffer,
  targetFormat: AudioFormat,
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  return withTempDir('nova-aconv-', async (dir) => {
    const inPath = assertPathInsideDir(join(dir, 'input.bin'), dir);
    const outPath = assertPathInsideDir(join(dir, `output.${targetFormat}`), dir);
    await writeFile(inPath, inputBuffer);

    const codecArgs: Record<AudioFormat, string[]> = {
      mp3: ['-vn', '-c:a', 'libmp3lame', '-b:a', '192k'],
      ogg: ['-vn', '-c:a', 'libvorbis', '-q:a', '4'],
      wav: ['-vn', '-c:a', 'pcm_s16le'],
      m4a: ['-vn', '-c:a', 'aac', '-b:a', '160k'],
      opus: ['-vn', '-c:a', 'libopus', '-b:a', '128k'],
    };

    await runFfmpeg(['-y', '-i', inPath, ...codecArgs[targetFormat], outPath]);
    const buffer = await readFile(outPath);
    const mimeMap: Record<AudioFormat, string> = {
      mp3: 'audio/mpeg',
      ogg: 'audio/ogg; codecs=opus',
      wav: 'audio/wav',
      m4a: 'audio/mp4',
      opus: 'audio/ogg; codecs=opus',
    };
    return {
      buffer,
      mimeType: mimeMap[targetFormat],
      fileName: `audio.${targetFormat}`,
    };
  });
}

export async function convertVideoToGifAndPlayback(
  inputBuffer: Buffer,
): Promise<{ gifBuffer: Buffer; mp4Buffer: Buffer }> {
  return withTempDir('nova-gif-', async (dir) => {
    const inPath = assertPathInsideDir(join(dir, 'input.bin'), dir);
    const palettePath = assertPathInsideDir(join(dir, 'palette.png'), dir);
    const gifPath = assertPathInsideDir(join(dir, 'output.gif'), dir);
    const mp4Path = assertPathInsideDir(join(dir, 'playback.mp4'), dir);
    await writeFile(inPath, inputBuffer);

    await runFfmpeg([
      '-y',
      '-t',
      String(MAX_GIF_DURATION_SEC),
      '-i',
      inPath,
      '-vf',
      'fps=12,scale=min(480\\,iw):-1:flags=lanczos,palettegen',
      palettePath,
    ]);

    await runFfmpeg([
      '-y',
      '-t',
      String(MAX_GIF_DURATION_SEC),
      '-i',
      inPath,
      '-i',
      palettePath,
      '-lavfi',
      'fps=12,scale=min(480\\,iw):-1:flags=lanczos[x];[x][1:v]paletteuse',
      gifPath,
    ]);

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

    const [gifBuffer, mp4Buffer] = await Promise.all([readFile(gifPath), readFile(mp4Path)]);
    return { gifBuffer, mp4Buffer };
  });
}

export interface MediaInfoSummary {
  kind: string;
  mimeType: string;
  sizeKb: number;
  format?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  fps?: string;
  videoCodec?: string;
  audioCodec?: string;
  bitrateKbps?: number;
  sampleRateHz?: number;
  channels?: number;
  isAnimated?: boolean;
  hasAudio?: boolean;
}

export async function inspectMediaBuffer(
  buffer: Buffer,
  kind: string,
  mimeType: string,
): Promise<MediaInfoSummary> {
  const sizeKb = Math.round((buffer.byteLength / 1024) * 10) / 10;

  if (kind === 'image' || kind === 'sticker') {
    const meta = await sharp(buffer).metadata();
    return {
      kind,
      mimeType,
      sizeKb,
      format: meta.format ?? 'unknown',
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      isAnimated: (meta.pages ?? 1) > 1,
      hasAudio: false,
    };
  }

  return withTempDir('nova-probe-', async (dir) => {
    const inPath = assertPathInsideDir(join(dir, 'media.bin'), dir);
    await writeFile(inPath, buffer);
    const probe = await runFfprobe(inPath);
    const videoStream = probe.streams.find((s) => s.codec_type === 'video');
    const audioStream = probe.streams.find((s) => s.codec_type === 'audio');
    const durationNum = probe.format?.duration ? Number(probe.format.duration) : undefined;
    const bitrateNum = probe.format?.bit_rate ? Number(probe.format.bit_rate) : undefined;

    return {
      kind,
      mimeType,
      sizeKb,
      ...(probe.format?.format_name ? { format: probe.format.format_name } : {}),
      ...(durationNum !== undefined && Number.isFinite(durationNum)
        ? { durationSec: Math.round(durationNum * 100) / 100 }
        : {}),
      ...(videoStream?.width !== undefined ? { width: videoStream.width } : {}),
      ...(videoStream?.height !== undefined ? { height: videoStream.height } : {}),
      ...(videoStream?.r_frame_rate ? { fps: videoStream.r_frame_rate } : {}),
      ...(videoStream?.codec_name ? { videoCodec: videoStream.codec_name } : {}),
      ...(audioStream?.codec_name ? { audioCodec: audioStream.codec_name } : {}),
      ...(bitrateNum !== undefined && Number.isFinite(bitrateNum)
        ? { bitrateKbps: Math.round(bitrateNum / 1000) }
        : {}),
      ...(audioStream?.sample_rate ? { sampleRateHz: Number(audioStream.sample_rate) } : {}),
      ...(audioStream?.channels !== undefined ? { channels: audioStream.channels } : {}),
      hasAudio: Boolean(audioStream),
    };
  });
}

async function runWithMediaGuard(
  senderId: string,
  reply: (text: string) => Promise<void>,
  fn: () => Promise<void>,
): Promise<void> {
  if (inFlightMediaUsers.has(senderId)) {
    await reply('Please wait for your previous media task to finish.');
    return;
  }
  inFlightMediaUsers.add(senderId);
  try {
    await trackJob('media', fn);
  } finally {
    inFlightMediaUsers.delete(senderId);
  }
}

const imgConvCommand: CommandHandler = {
  name: 'imgconv',
  aliases: ['to'],
  description: 'Convert image format to png, jpg, webp, avif, or tiff',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    const fmt = ctx.command.args[0]?.toLowerCase() as ImageTargetFormat | undefined;
    if (!fmt || !['png', 'jpg', 'jpeg', 'webp', 'avif', 'tiff'].includes(fmt)) {
      await ctx.reply(`Usage: ${ctx.command.prefix}imgconv <png|jpg|webp|avif|tiff>`);
      return;
    }
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to an image with ${ctx.command.prefix}imgconv ${fmt}.`);
      return;
    }

    await runWithMediaGuard(ctx.message.senderId, ctx.reply, async () => {
      try {
        const media = await ctx.message.downloadMedia!();
        if (media.kind !== 'image' && media.kind !== 'sticker') {
          await ctx.reply('Please provide or reply to an image.');
          return;
        }
        const out = await convertImageFormat(media.buffer, fmt);
        if ((fmt === 'jpg' || fmt === 'jpeg' || fmt === 'png') && ctx.gateway.sendImage) {
          await ctx.gateway.sendImage(ctx.message.chatId, out.buffer, {
            replyToMessageId: ctx.message.id,
          });
          return;
        }
        if (ctx.gateway.sendDocument) {
          await ctx.gateway.sendDocument(ctx.message.chatId, out.buffer, {
            mimetype: out.mimeType,
            fileName: `converted.${out.extension}`,
            replyToMessageId: ctx.message.id,
          });
        }
      } catch (error) {
        await ctx.reply(`Image conversion failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const upscaleCommand: CommandHandler = {
  name: 'upscale',
  description: 'High-quality Lanczos3 image resize (2x or 4x, capped at 4096px)',
  permission: 'public',
  cooldownMs: 6000,
  async execute(ctx) {
    const rawFactor = ctx.command.args[0] ?? '2';
    const factor = rawFactor === '4' ? 4 : rawFactor === '2' ? 2 : null;
    if (!factor) {
      await ctx.reply(`Usage: ${ctx.command.prefix}upscale [2|4]`);
      return;
    }
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to an image with ${ctx.command.prefix}upscale ${factor}.`);
      return;
    }

    await runWithMediaGuard(ctx.message.senderId, ctx.reply, async () => {
      try {
        const media = await ctx.message.downloadMedia!();
        if (media.kind !== 'image') {
          await ctx.reply('Please provide or reply to a static image.');
          return;
        }
        const res = await upscaleImageLanczos3(media.buffer, factor);
        if (ctx.gateway.sendImage) {
          await ctx.gateway.sendImage(ctx.message.chatId, res.buffer, {
            caption: `Upscaled (Lanczos3): ${res.width}x${res.height}px`,
            replyToMessageId: ctx.message.id,
          });
        }
      } catch (error) {
        await ctx.reply(`Upscale failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const exifCommand: CommandHandler = {
  name: 'exif',
  description: 'Inspect image EXIF/IPTC/XMP/ICC metadata and warn if GPS coordinates exist',
  permission: 'public',
  cooldownMs: 4000,
  async execute(ctx) {
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to an image with ${ctx.command.prefix}exif.`);
      return;
    }

    try {
      const media = await ctx.message.downloadMedia();
      if (media.kind !== 'image' && media.kind !== 'document') {
        await ctx.reply('Please provide or reply to an image.');
        return;
      }
      const info = await inspectImageExif(media.buffer);
      const lines = [
        '*Image Metadata (EXIF)*',
        `- Format: ${info.format}`,
        ...(info.width && info.height ? [`- Dimensions: ${info.width}x${info.height}px`] : []),
        ...(info.camera ? [`- Camera: ${info.camera}`] : []),
        ...(info.lens ? [`- Lens: ${info.lens}`] : []),
        ...(info.dateTaken ? [`- Date Taken: ${info.dateTaken}`] : []),
        ...(info.orientation ? [`- Orientation: ${info.orientation}`] : []),
        `- ICC/XMP Profile: ${info.hasIccOrXmp ? 'present' : 'none'}`,
        info.hasGps
          ? `⚠️ *GPS Coordinates Detected:* ${info.gpsSummary ?? 'present'}`
          : '- GPS Coordinates: none',
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`EXIF inspection failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const thumbCommand: CommandHandler = {
  name: 'thumb',
  description: 'Generate a cropped thumbnail (16:9, 1:1, 9:16, or WxH)',
  permission: 'public',
  cooldownMs: 4000,
  async execute(ctx) {
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to an image with ${ctx.command.prefix}thumb [16:9|1:1|9:16|WxH].`);
      return;
    }

    try {
      const media = await ctx.message.downloadMedia();
      if (media.kind !== 'image') {
        await ctx.reply('Please provide or reply to an image.');
        return;
      }
      const res = await generateThumbnail(media.buffer, ctx.command.args[0]);
      if (ctx.gateway.sendImage) {
        await ctx.gateway.sendImage(ctx.message.chatId, res.buffer, {
          caption: `Thumbnail ${res.width}x${res.height}px`,
          replyToMessageId: ctx.message.id,
        });
      }
    } catch (error) {
      await ctx.reply(`Thumbnail failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const vconvCommand: CommandHandler = {
  name: 'vconv',
  description: 'Convert video format (mp4, webm, mov, mkv)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    const fmt = ctx.command.args[0]?.toLowerCase() as VideoFormat | undefined;
    if (!fmt || !['mp4', 'webm', 'mov', 'mkv'].includes(fmt)) {
      await ctx.reply(`Usage: ${ctx.command.prefix}vconv <mp4|webm|mov|mkv>`);
      return;
    }
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to a video with ${ctx.command.prefix}vconv ${fmt}.`);
      return;
    }

    await runWithMediaGuard(ctx.message.senderId, ctx.reply, async () => {
      try {
        const media = await ctx.message.downloadMedia!();
        if (media.kind !== 'video') {
          await ctx.reply('Please provide or reply to a video.');
          return;
        }
        const out = await convertVideoFormat(media.buffer, fmt);
        if (fmt === 'mp4' && ctx.gateway.sendVideo) {
          await ctx.gateway.sendVideo(ctx.message.chatId, out.buffer, {
            replyToMessageId: ctx.message.id,
          });
          return;
        }
        if (ctx.gateway.sendDocument) {
          await ctx.gateway.sendDocument(ctx.message.chatId, out.buffer, {
            mimetype: out.mimeType,
            fileName: out.fileName,
            replyToMessageId: ctx.message.id,
          });
        }
      } catch (error) {
        await ctx.reply(`Video conversion failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const vcompressCommand: CommandHandler = {
  name: 'vcompress',
  description: 'Compress video for WhatsApp (low, med, high)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    const presetRaw = (ctx.command.args[0] ?? 'med').toLowerCase();
    if (!['low', 'med', 'high'].includes(presetRaw)) {
      await ctx.reply(`Usage: ${ctx.command.prefix}vcompress [low|med|high]`);
      return;
    }
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to a video with ${ctx.command.prefix}vcompress ${presetRaw}.`);
      return;
    }

    await runWithMediaGuard(ctx.message.senderId, ctx.reply, async () => {
      try {
        const media = await ctx.message.downloadMedia!();
        if (media.kind !== 'video') {
          await ctx.reply('Please provide or reply to a video.');
          return;
        }
        const out = await compressVideo(media.buffer, presetRaw as CompressionPreset);
        const origKb = Math.round(media.buffer.byteLength / 1024);
        const newKb = Math.round(out.byteLength / 1024);
        if (ctx.gateway.sendVideo) {
          await ctx.gateway.sendVideo(ctx.message.chatId, out, {
            caption: `Compressed (${presetRaw}): ${origKb} KB -> ${newKb} KB`,
            replyToMessageId: ctx.message.id,
          });
        }
      } catch (error) {
        await ctx.reply(`Video compression failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const aconvCommand: CommandHandler = {
  name: 'aconv',
  description: 'Convert audio format (mp3, ogg, wav, m4a, opus)',
  permission: 'public',
  cooldownMs: 8000,
  async execute(ctx) {
    const fmt = ctx.command.args[0]?.toLowerCase() as AudioFormat | undefined;
    if (!fmt || !['mp3', 'ogg', 'wav', 'm4a', 'opus'].includes(fmt)) {
      await ctx.reply(`Usage: ${ctx.command.prefix}aconv <mp3|ogg|wav|m4a|opus>`);
      return;
    }
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Reply to an audio/voice note with ${ctx.command.prefix}aconv ${fmt}.`);
      return;
    }

    await runWithMediaGuard(ctx.message.senderId, ctx.reply, async () => {
      try {
        const media = await ctx.message.downloadMedia!();
        if (media.kind !== 'audio' && media.kind !== 'video') {
          await ctx.reply('Please provide or reply to an audio or video file.');
          return;
        }
        const out = await convertAudioFormat(media.buffer, fmt);
        if ((fmt === 'mp3' || fmt === 'ogg' || fmt === 'opus') && ctx.gateway.sendAudio) {
          await ctx.gateway.sendAudio(ctx.message.chatId, out.buffer, {
            mimetype: out.mimeType,
            replyToMessageId: ctx.message.id,
          });
          return;
        }
        if (ctx.gateway.sendDocument) {
          await ctx.gateway.sendDocument(ctx.message.chatId, out.buffer, {
            mimetype: out.mimeType,
            fileName: out.fileName,
            replyToMessageId: ctx.message.id,
          });
        }
      } catch (error) {
        await ctx.reply(`Audio conversion failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const toAudioCommand: CommandHandler = {
  name: 'toaudio',
  aliases: ['mp3'],
  description: 'Extract audio track from a video (mp3, m4a, opus)',
  permission: 'public',
  cooldownMs: 8000,
  async execute(ctx) {
    const fmtRaw = (ctx.command.args[0] ?? 'mp3').toLowerCase();
    if (!['mp3', 'm4a', 'opus'].includes(fmtRaw)) {
      await ctx.reply(`Usage: ${ctx.command.prefix}toaudio [mp3|m4a|opus]`);
      return;
    }
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to a video with ${ctx.command.prefix}toaudio.`);
      return;
    }

    await runWithMediaGuard(ctx.message.senderId, ctx.reply, async () => {
      try {
        const media = await ctx.message.downloadMedia!();
        if (media.kind !== 'video') {
          await ctx.reply('Please provide or reply to a video.');
          return;
        }
        const out = await convertAudioFormat(media.buffer, fmtRaw as AudioFormat);
        if (ctx.gateway.sendAudio) {
          await ctx.gateway.sendAudio(ctx.message.chatId, out.buffer, {
            mimetype: out.mimeType,
            replyToMessageId: ctx.message.id,
          });
        }
      } catch (error) {
        await ctx.reply(`Audio extraction failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const gifCommand: CommandHandler = {
  name: 'gif',
  description: 'Convert a short video (max 10s) into an animated GIF/MP4 (add "doc" for .gif file)',
  permission: 'public',
  cooldownMs: 8000,
  async execute(ctx) {
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to a video with ${ctx.command.prefix}gif.`);
      return;
    }

    const sendAsDoc = ctx.command.args[0]?.toLowerCase() === 'doc';

    await runWithMediaGuard(ctx.message.senderId, ctx.reply, async () => {
      try {
        const media = await ctx.message.downloadMedia!();
        if (media.kind !== 'video') {
          await ctx.reply('Please provide or reply to a video.');
          return;
        }
        const out = await convertVideoToGifAndPlayback(media.buffer);
        if (sendAsDoc && ctx.gateway.sendDocument) {
          await ctx.gateway.sendDocument(ctx.message.chatId, out.gifBuffer, {
            mimetype: 'image/gif',
            fileName: 'animation.gif',
            replyToMessageId: ctx.message.id,
          });
          return;
        }
        if (ctx.gateway.sendVideo) {
          await ctx.gateway.sendVideo(ctx.message.chatId, out.mp4Buffer, {
            gifPlayback: true,
            replyToMessageId: ctx.message.id,
          });
        }
      } catch (error) {
        await ctx.reply(`GIF conversion failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const mediaInfoCommand: CommandHandler = {
  name: 'mediainfo',
  description: 'Inspect technical metadata of any image, sticker, audio, or video',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.message.downloadMedia) {
      await ctx.reply(`Send or reply to any media with ${ctx.command.prefix}mediainfo.`);
      return;
    }

    try {
      const media = await ctx.message.downloadMedia();
      const info = await inspectMediaBuffer(media.buffer, media.kind, media.mimeType);
      const lines = [
        '*Media Info*',
        `- Kind: ${info.kind}`,
        `- MIME: ${info.mimeType}`,
        `- Size: ${info.sizeKb} KB`,
        ...(info.format ? [`- Format: ${info.format}`] : []),
        ...(info.durationSec !== undefined ? [`- Duration: ${info.durationSec}s`] : []),
        ...(info.width && info.height ? [`- Resolution: ${info.width}x${info.height}`] : []),
        ...(info.fps ? [`- FPS: ${info.fps}`] : []),
        ...(info.videoCodec ? [`- Video Codec: ${info.videoCodec}`] : []),
        ...(info.audioCodec ? [`- Audio Codec: ${info.audioCodec}`] : []),
        ...(info.bitrateKbps !== undefined ? [`- Bitrate: ${info.bitrateKbps} kbps`] : []),
        ...(info.sampleRateHz !== undefined ? [`- Sample Rate: ${info.sampleRateHz} Hz`] : []),
        ...(info.channels !== undefined ? [`- Channels: ${info.channels}`] : []),
        ...(info.isAnimated !== undefined ? [`- Animated: ${info.isAnimated ? 'yes' : 'no'}`] : []),
        ...(info.hasAudio !== undefined ? [`- Audio Track: ${info.hasAudio ? 'yes' : 'no'}`] : []),
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`MediaInfo failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

export const mediaPlugin: Plugin = {
  name: 'media',
  version: '1.0.0',
  description: 'Image, audio, video, GIF, and technical media inspection toolkit',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    imgConvCommand,
    upscaleCommand,
    exifCommand,
    thumbCommand,
    vconvCommand,
    vcompressCommand,
    aconvCommand,
    toAudioCommand,
    gifCommand,
    mediaInfoCommand,
  ],
};

export default mediaPlugin;
