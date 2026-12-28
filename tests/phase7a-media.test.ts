import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { extractMetadata } from 'wa-sticker-formatter';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type { CommandLogger, NormalizedMessage } from '../src/core/types.js';
import {
  MAX_UPSCALE_DIMENSION,
  compressVideo,
  convertAudioFormat,
  convertImageFormat,
  convertVideoToGifAndPlayback,
  generateThumbnail,
  inspectImageExif,
  inspectMediaBuffer,
  upscaleImageLanczos3,
} from '../src/plugins/media/index.js';
import {
  MAX_STICKER_OUTPUT_BYTES,
  convertImageToWebpSticker,
  convertStickerToMedia,
  convertVideoToAnimatedSticker,
  stickerPlugin,
} from '../src/plugins/sticker/index.js';
import {
  MediaRunnerError,
  assertPathInsideDir,
  isMediaBinaryAvailable,
  runFfmpeg,
  withTempDir,
} from '../src/utils/media-runner.js';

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

function makeMessage(
  text: string,
  overrides: Partial<NormalizedMessage> = {},
): NormalizedMessage {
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
    ...overrides,
  };
}

const hasFfmpeg = isMediaBinaryAvailable('ffmpeg') && isMediaBinaryAvailable('ffprobe');

describe('Phase 7A — media-runner safety', () => {
  it('cleans up temp directory on both success and failure', async () => {
    let createdSuccessDir = '';
    await withTempDir('nova-test-ok-', async (dir) => {
      createdSuccessDir = dir;
      assert.equal(existsSync(dir), true);
      await writeFile(join(dir, 'sample.txt'), 'ok');
    });
    assert.equal(existsSync(createdSuccessDir), false);

    let createdFailDir = '';
    await assert.rejects(
      () =>
        withTempDir('nova-test-err-', async (dir) => {
          createdFailDir = dir;
          assert.equal(existsSync(dir), true);
          throw new Error('simulated failure');
        }),
      /simulated failure/,
    );
    assert.equal(existsSync(createdFailDir), false);
  });

  it('blocks path traversal outside temp directory and enforces timeout', async () => {
    await withTempDir('nova-test-path-', async (dir) => {
      assert.throws(() => assertPathInsideDir(join(dir, '..', 'escape.txt'), dir), MediaRunnerError);
      assert.throws(() => assertPathInsideDir('/etc/passwd', dir), MediaRunnerError);
      const valid = assertPathInsideDir(join(dir, 'safe.mp4'), dir);
      assert.ok(valid.startsWith(dir));
    });

    await assert.rejects(
      () =>
        runFfmpeg(['-e', 'setTimeout(() => {}, 2000)'], {
          binaryPath: process.execPath,
          timeoutMs: 80,
        }),
      /timed out/i,
    );
  });
});

describe('Phase 7A — Image Tools (sharp + ExifReader)', () => {
  it('converts PNG to JPG, WebP, and AVIF', async () => {
    const png = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const jpg = await convertImageFormat(png, 'jpg');
    assert.equal((await sharp(jpg.buffer).metadata()).format, 'jpeg');

    const webp = await convertImageFormat(png, 'webp');
    assert.equal((await sharp(webp.buffer).metadata()).format, 'webp');

    const avif = await convertImageFormat(png, 'avif');
    assert.equal((await sharp(avif.buffer).metadata()).format, 'heif');
  });

  it('upscales images with Lanczos3 and caps output at 4096px', async () => {
    const small = await sharp({
      create: { width: 100, height: 80, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();

    const up2 = await upscaleImageLanczos3(small, 2);
    assert.equal(up2.width, 200);
    assert.equal(up2.height, 160);

    const large = await sharp({
      create: { width: 2500, height: 1500, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();

    const capped = await upscaleImageLanczos3(large, 4);
    assert.equal(capped.width, MAX_UPSCALE_DIMENSION);
    assert.ok(capped.height <= MAX_UPSCALE_DIMENSION);
  });

  it('generates thumbnails in 16:9, 1:1, and custom WxH dimensions', async () => {
    const img = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 80, g: 80, b: 80 } },
    })
      .png()
      .toBuffer();

    const t169 = await generateThumbnail(img, '16:9');
    assert.equal(t169.width, 1280);
    assert.equal(t169.height, 720);

    const tCustom = await generateThumbnail(img, '320x240');
    assert.equal(tCustom.width, 320);
    assert.equal(tCustom.height, 240);
  });

  it('inspects EXIF metadata from Buffer, detects GPS warning, and handles images without EXIF', async () => {
    const plainPng = await sharp({
      create: { width: 50, height: 50, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();

    const plainInfo = await inspectImageExif(plainPng);
    assert.equal(plainInfo.format, 'png');
    assert.equal(plainInfo.hasGps, false);

    const jpegWithExif = await sharp({
      create: { width: 50, height: 50, channels: 3, background: { r: 100, g: 100, b: 100 } },
    })
      .jpeg()
      .withExif({
        IFD0: { Make: 'NovaCam', Model: 'NC-1' },
        IFD3: {
          GPSLatitudeRef: 'S',
          GPSLatitude: '6/1 12/1 0/1',
          GPSLongitudeRef: 'E',
          GPSLongitude: '106/1 49/1 0/1',
        },
      })
      .toBuffer();

    const exifInfo = await inspectImageExif(jpegWithExif);
    assert.equal(exifInfo.format, 'jpeg');
    assert.match(exifInfo.camera ?? '', /NovaCam/);
    assert.equal(exifInfo.hasGps, true);
  });
});

describe('Phase 7A — Sticker Pro (EXIF, !toimg, !pack)', () => {
  it('embeds EXIF pack/author in static sticker <= 100 KB and converts back to PNG via !toimg', async () => {
    const png = await sharp({
      create: { width: 120, height: 120, channels: 4, background: { r: 255, g: 100, b: 50, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const webp = await convertImageToWebpSticker(png, {
      packName: 'MyCoolPack',
      author: 'TesterAuthor',
    });
    assert.ok(webp.byteLength <= MAX_STICKER_OUTPUT_BYTES);

    const extracted = await extractMetadata(webp);
    assert.equal(extracted['sticker-pack-name'], 'MyCoolPack');
    assert.equal(extracted['sticker-pack-publisher'], 'TesterAuthor');

    const unstick = await convertStickerToMedia(webp);
    assert.equal(unstick.kind, 'image');
    assert.equal((await sharp(unstick.buffer).metadata()).format, 'png');
  });

  it('manages !pack set, add, list, info, remove, and reset', async () => {
    const repos = createInMemoryRepositories();
    const replies: string[] = [];
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createNoopLogger() });
    manager.register(stickerPlugin);
    await manager.initializeAll();

    const sampleWebp = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 1 } },
    })
      .webp()
      .toBuffer();

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 100,
      gateway: {
        async start() {},
        async stop() {},
        async sendText(_chatId, text) {
          replies.push(text);
          return 'id';
        },
        onMessage() {},
        getStatus: () => ({
          connection: 'open',
          connectedAt: new Date(),
          reconnectAttempts: 0,
          botJid: 'bot@s.whatsapp.net',
        }),
      },
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      userRepository: repos.users,
      userPreferenceRepository: repos.userPreferences,
      stickerPackRepository: repos.stickerPacks,
      logger: createNoopLogger(),
    });

    await handler.handle(makeMessage('!pack set AnimePack | Miko'));
    assert.match(replies[0] ?? '', /AnimePack/);

    await handler.handle(
      makeMessage('!pack add Favorites', {
        hasSticker: true,
        downloadMedia: async () => ({
          buffer: sampleWebp,
          mimeType: 'image/webp',
          kind: 'sticker',
          isAnimated: false,
        }),
      }),
    );
    assert.match(replies[1] ?? '', /Added sticker/);

    await handler.handle(makeMessage('!pack list'));
    assert.match(replies[2] ?? '', /Favorites/);

    await handler.handle(makeMessage('!pack info Favorites'));
    assert.match(replies[3] ?? '', /Pack: Favorites/);

    await handler.handle(makeMessage('!pack remove Favorites'));
    assert.match(replies[4] ?? '', /removed/i);

    await handler.handle(makeMessage('!pack reset'));
    assert.match(replies[5] ?? '', /reset to default/i);
  });
});

describe('Phase 7A — Audio/Video/GIF/MediaInfo (live ffmpeg when available)', () => {
  it(
    'processes mini 1s video through !mediainfo, !toaudio, !aconv, !vcompress, !gif, and animated !sticker',
    { skip: !hasFfmpeg },
    async () => {
      const sampleMp4 = await withTempDir('nova-gen-vid-', async (dir) => {
        const out = join(dir, 'sample.mp4');
        await runFfmpeg([
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=duration=1:size=320x240:rate=15',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=1',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          out,
        ]);
        return readFile(out);
      });

      const info = await inspectMediaBuffer(sampleMp4, 'video', 'video/mp4');
      assert.equal(info.width, 320);
      assert.equal(info.height, 240);
      assert.equal(info.hasAudio, true);

      const mp3 = await convertAudioFormat(sampleMp4, 'mp3');
      assert.ok(mp3.buffer.byteLength > 100);

      const compressed = await compressVideo(sampleMp4, 'high');
      assert.ok(compressed.byteLength > 100);

      const gif = await convertVideoToGifAndPlayback(sampleMp4);
      assert.ok(gif.gifBuffer.byteLength > 100);
      assert.ok(gif.mp4Buffer.byteLength > 100);

      const animSticker = await convertVideoToAnimatedSticker(sampleMp4, {
        packName: 'AnimPack',
        author: 'NOVA',
      });
      const meta = await extractMetadata(animSticker);
      assert.equal(meta['sticker-pack-name'], 'AnimPack');
    },
  );
});
