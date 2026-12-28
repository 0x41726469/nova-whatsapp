import sharp from 'sharp';
import type { CommandLogger, CommandHandler, Plugin } from '../../core/types.js';
import {
  SSRFError,
  ssrfSafePinnedFetch,
  validateSafeUrl,
  type DnsLookupFn,
} from '../../utils/ssrf-guard.js';
import { AsyncSemaphore } from '../../utils/ytdlp-runner.js';
import { trackJob } from '../../utils/runtime-metrics.js';
import { convertImageToWebpSticker } from '../sticker/index.js';

export const MAX_RMBG_INPUT_BYTES = 10 * 1024 * 1024;
export const DEFAULT_RMBG_MAX_DIMENSION = 1280;
export const DEFAULT_SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;

const rmbgSemaphore = new AsyncSemaphore(1);
const screenshotSemaphore = new AsyncSemaphore(1);
const inFlightRmbgUsers = new Set<string>();
const inFlightScreenshotUsers = new Set<string>();

export async function preResizeForRmbg(
  inputBuffer: Buffer,
  maxDimension = Number(process.env.RMBG_MAX_DIMENSION ?? DEFAULT_RMBG_MAX_DIMENSION) ||
    DEFAULT_RMBG_MAX_DIMENSION,
): Promise<Buffer> {
  if (inputBuffer.byteLength === 0) {
    throw new Error('Image buffer is empty.');
  }
  if (inputBuffer.byteLength > MAX_RMBG_INPUT_BYTES) {
    throw new Error('Image exceeds maximum allowed size of 10 MB.');
  }

  return sharp(inputBuffer)
    .rotate()
    .resize(maxDimension, maxDimension, {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .png()
    .toBuffer();
}

export type RemoveBgImpl = (
  image: Blob,
  config: {
    model: 'small' | 'medium';
    output: { format: 'image/png'; quality: number };
    progress?: (key: string, current: number, total: number) => void;
  },
) => Promise<Blob>;

export async function removeImageBackground(
  inputBuffer: Buffer,
  options: {
    model?: 'small' | 'medium';
    maxDimension?: number;
    timeoutMs?: number;
    removeBgImpl?: RemoveBgImpl;
    logger?: CommandLogger;
  } = {},
): Promise<Buffer> {
  const model =
    options.model ?? (process.env.RMBG_DEFAULT_MODEL === 'medium' ? 'medium' : 'small');
  const timeoutMs =
    options.timeoutMs ?? (Number(process.env.RMBG_TIMEOUT_MS ?? 60_000) || 60_000);

  return rmbgSemaphore.withPermit(async () => {
    const resizedPng = await preResizeForRmbg(inputBuffer, options.maxDimension);

    let removeBgFn: RemoveBgImpl;
    if (options.removeBgImpl) {
      removeBgFn = options.removeBgImpl;
    } else {
      const mod = await import('@imgly/background-removal-node');
      removeBgFn = mod.removeBackground as unknown as RemoveBgImpl;
    }

    const inputBlob = new Blob([new Uint8Array(resizedPng)], { type: 'image/png' });
    let lastProgressBucket = -1;

    const runPromise = removeBgFn(inputBlob, {
      model,
      output: { format: 'image/png', quality: 0.9 },
      progress: (key, current, total) => {
        if (options.logger && total > 0) {
          const pct = Math.floor((current / total) * 100);
          const bucket = Math.floor(pct / 25);
          if (bucket > lastProgressBucket) {
            lastProgressBucket = bucket;
            options.logger.debug({ key, pct }, 'Background removal progress');
          }
        }
      },
    });

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Background removal timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
    });

    const resultBlob = await Promise.race([runPromise, timeoutPromise]);
    return Buffer.from(await resultBlob.arrayBuffer());
  });
}

export type ScreenshotMode = 'desktop' | 'mobile' | 'full';

export function parseScreenshotArgs(args: readonly string[]): {
  url: string;
  mode: ScreenshotMode;
} {
  let url = '';
  let mode: ScreenshotMode = 'desktop';

  for (const raw of args) {
    const token = raw.trim();
    if (!token) continue;
    const lower = token.toLowerCase();
    if (lower === 'mobile' || lower === 'full' || lower === 'desktop') {
      mode = lower;
      continue;
    }
    if (!url) {
      url = token;
    }
  }

  if (!url) {
    throw new Error('URL is required.');
  }

  return { url, mode };
}

export interface RouteLike {
  request(): {
    url(): string;
    method(): string;
    headers(): Record<string, string>;
  };
  abort(errorCode?: string): Promise<void>;
  fulfill(response: {
    status: number;
    headers: Record<string, string>;
    body: Buffer;
  }): Promise<void>;
}

/**
 * Builds a strict Playwright route interceptor that NEVER calls route.continue().
 * Blocks non-http(s) schemes and proxies http(s) requests through ssrfSafePinnedFetch.
 */
export function createPlaywrightRouteHandler(
  options: {
    pinnedFetchImpl?: typeof ssrfSafePinnedFetch;
    maxBytes?: number;
    timeoutMs?: number;
    lookupFn?: DnsLookupFn;
  } = {},
): (route: RouteLike) => Promise<void> {
  const pinnedFetch = options.pinnedFetchImpl ?? ssrfSafePinnedFetch;
  const maxBytes = options.maxBytes ?? DEFAULT_SCREENSHOT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? 15_000;

  return async (route: RouteLike): Promise<void> => {
    const req = route.request();
    const rawUrl = req.url();

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      await route.abort('blockedbyclient');
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      await route.abort('blockedbyclient');
      return;
    }

    try {
      const res = await pinnedFetch(rawUrl, {
        method: req.method(),
        headers: req.headers(),
        timeoutMs,
        maxRedirects: 5,
        maxBytes,
        ...(options.lookupFn ? { lookupFn: options.lookupFn } : {}),
      });

      await route.fulfill({
        status: res.status,
        headers: res.headers,
        body: res.body,
      });
    } catch {
      await route.abort('blockedbyclient');
    }
  };
}

type PlaywrightBrowser = {
  newContext(options: Record<string, unknown>): Promise<{
    route(url: string, handler: (route: RouteLike) => Promise<void>): Promise<void>;
    on(event: string, listener: (...args: unknown[]) => void): void;
    newPage(): Promise<{
      on(event: string, listener: (...args: unknown[]) => void): void;
      goto(url: string, options: Record<string, unknown>): Promise<{ status(): number } | null>;
      waitForTimeout(ms: number): Promise<void>;
      screenshot(options: Record<string, unknown>): Promise<Buffer>;
      close(): Promise<void>;
    }>;
    close(): Promise<void>;
  }>;
  close(): Promise<void>;
};

let sharedBrowser: PlaywrightBrowser | null = null;
let idleCloseTimer: NodeJS.Timeout | null = null;

function scheduleBrowserIdleClose(idleMs: number): void {
  if (idleCloseTimer !== null) {
    clearTimeout(idleCloseTimer);
  }
  idleCloseTimer = setTimeout(() => {
    idleCloseTimer = null;
    if (sharedBrowser) {
      const toClose = sharedBrowser;
      sharedBrowser = null;
      void toClose.close().catch(() => {});
    }
  }, idleMs);
  idleCloseTimer.unref?.();
}

export async function closeSharedPlaywrightBrowser(): Promise<void> {
  if (idleCloseTimer !== null) {
    clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
  if (sharedBrowser) {
    const toClose = sharedBrowser;
    sharedBrowser = null;
    await toClose.close().catch(() => {});
  }
}

export async function captureWebsiteScreenshot(
  rawUrl: string,
  mode: ScreenshotMode = 'desktop',
  options: { timeoutMs?: number; maxBytes?: number; idleCloseMs?: number } = {},
): Promise<{ buffer: Buffer; mimeType: string; isDocumentFallback: boolean; statusCode: number }> {
  const validatedUrl = await validateSafeUrl(rawUrl);
  const timeoutMs =
    options.timeoutMs ?? (Number(process.env.SCREENSHOT_TIMEOUT_MS ?? 30_000) || 30_000);
  const maxBytes =
    options.maxBytes ??
    (Number(process.env.SCREENSHOT_MAX_BYTES ?? DEFAULT_SCREENSHOT_MAX_BYTES) ||
      DEFAULT_SCREENSHOT_MAX_BYTES);
  const idleCloseMs =
    options.idleCloseMs ?? (Number(process.env.PLAYWRIGHT_IDLE_CLOSE_MS ?? 120_000) || 120_000);

  return screenshotSemaphore.withPermit(async () => {
    if (!sharedBrowser) {
      const pw = await import('playwright');
      try {
        sharedBrowser = (await pw.chromium.launch({
          headless: true,
          args: ['--no-sandbox', '--disable-dev-shm-usage'],
        })) as unknown as PlaywrightBrowser;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes("Executable doesn't exist") || msg.includes('playwright install')) {
          throw new Error(
            'Playwright Chromium binary is not installed. Run: npx playwright install chromium',
          );
        }
        throw error;
      }
    }

    scheduleBrowserIdleClose(idleCloseMs);

    const viewport =
      mode === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 720 };

    const context = await sharedBrowser.newContext({
      viewport,
      serviceWorkers: 'block',
      acceptDownloads: false,
      ignoreHTTPSErrors: false,
    });

    const routeHandler = createPlaywrightRouteHandler({
      maxBytes,
      timeoutMs: Math.min(timeoutMs, 15_000),
    });
    await context.route('**/*', routeHandler);
    context.on('page', (popupUnknown) => {
      const popup = popupUnknown as { close?: () => Promise<void> };
      void popup.close?.().catch(() => {});
    });

    const page = await context.newPage();
    page.on('dialog', (dialogUnknown) => {
      const dialog = dialogUnknown as { dismiss?: () => Promise<void> };
      void dialog.dismiss?.().catch(() => {});
    });

    try {
      const navRes = await page.goto(validatedUrl.toString(), {
        waitUntil: 'load',
        timeout: timeoutMs,
      });
      await page.waitForTimeout(500);

      const statusCode = navRes?.status() ?? 200;
      const rawPng = await page.screenshot({
        fullPage: mode === 'full',
        type: 'png',
      });

      if (rawPng.byteLength <= maxBytes) {
        return {
          buffer: rawPng,
          mimeType: 'image/png',
          isDocumentFallback: false,
          statusCode,
        };
      }

      const compressedJpeg = await sharp(rawPng).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
      return {
        buffer: compressedJpeg,
        mimeType: 'image/jpeg',
        isDocumentFallback: compressedJpeg.byteLength > maxBytes,
        statusCode,
      };
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
      scheduleBrowserIdleClose(idleCloseMs);
    }
  });
}

const removeBgCommand: CommandHandler = {
  name: 'removebg',
  aliases: ['nobg', 'rmbg'],
  description: 'Remove image background (options: hd, sticker)',
  permission: 'public',
  cooldownMs: 15000,
  async execute(ctx) {
    if (!ctx.message.downloadMedia && !ctx.message.downloadImage) {
      await ctx.reply(
        `Send or reply to an image with ${ctx.command.prefix}removebg [hd|sticker].`,
      );
      return;
    }

    if (inFlightRmbgUsers.has(ctx.message.senderId)) {
      await ctx.reply('Please wait for your previous background removal task to finish.');
      return;
    }

    const argsLower = ctx.command.args.map((a) => a.toLowerCase());
    const model: 'small' | 'medium' = argsLower.includes('hd') ? 'medium' : 'small';
    const asSticker = argsLower.includes('sticker');

    inFlightRmbgUsers.add(ctx.message.senderId);
    try {
      const imageBuffer = ctx.message.downloadMedia
        ? (await ctx.message.downloadMedia()).buffer
        : await ctx.message.downloadImage!();

      await ctx.reply('Removing background, please wait...');
      const pngBuffer = await trackJob('rmbg', () =>
        removeImageBackground(imageBuffer, {
          model,
          logger: ctx.logger,
        }),
      );

      if (asSticker && ctx.gateway.sendSticker) {
        const stickerBuf = await convertImageToWebpSticker(pngBuffer, {
          packName: ctx.botName,
          author: 'nova-bot',
        });
        await ctx.gateway.sendSticker(ctx.message.chatId, stickerBuf, ctx.message.id);
        return;
      }

      if (ctx.gateway.sendDocument) {
        await ctx.gateway.sendDocument(ctx.message.chatId, pngBuffer, {
          mimetype: 'image/png',
          fileName: 'no-bg.png',
          caption: `Background removed (${model})`,
          replyToMessageId: ctx.message.id,
        });
        return;
      }

      await ctx.reply('Gateway does not support sending documents.');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Background removal failed: ${msg}`);
    } finally {
      inFlightRmbgUsers.delete(ctx.message.senderId);
    }
  },
};

const screenshotCommand: CommandHandler = {
  name: 'ss',
  aliases: ['screenshot', 'webshot'],
  description: 'Capture a public website screenshot (options: full, mobile)',
  permission: 'public',
  cooldownMs: 15000,
  async execute(ctx) {
    let parsed: { url: string; mode: ScreenshotMode };
    try {
      parsed = parseScreenshotArgs(ctx.command.args);
    } catch {
      await ctx.reply(`Usage: ${ctx.command.prefix}ss <https://example.com> [full|mobile]`);
      return;
    }

    if (inFlightScreenshotUsers.has(ctx.message.senderId)) {
      await ctx.reply('Please wait for your previous screenshot request to finish.');
      return;
    }

    inFlightScreenshotUsers.add(ctx.message.senderId);
    try {
      const res = await trackJob('screenshot', () =>
        captureWebsiteScreenshot(parsed.url, parsed.mode),
      );
      const caption = `Screenshot (${parsed.mode}) — HTTP ${res.statusCode}`;

      if (!res.isDocumentFallback && ctx.gateway.sendImage) {
        await ctx.gateway.sendImage(ctx.message.chatId, res.buffer, {
          caption,
          replyToMessageId: ctx.message.id,
        });
        return;
      }

      if (ctx.gateway.sendDocument) {
        await ctx.gateway.sendDocument(ctx.message.chatId, res.buffer, {
          mimetype: res.mimeType,
          fileName: res.mimeType === 'image/png' ? 'screenshot.png' : 'screenshot.jpg',
          caption,
          replyToMessageId: ctx.message.id,
        });
        return;
      }

      await ctx.reply('Gateway does not support sending images.');
    } catch (error) {
      if (error instanceof SSRFError) {
        await ctx.reply(`Blocked by SSRF guard: ${error.message}`);
        return;
      }
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Screenshot failed: ${msg}`);
    } finally {
      inFlightScreenshotUsers.delete(ctx.message.senderId);
    }
  },
};

export const heavyMediaPlugin: Plugin = {
  name: 'heavy-media',
  version: '1.0.0',
  description: 'Heavy media tools: AI background remover and SSRF-safe website screenshot',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [removeBgCommand, screenshotCommand],
  async shutdown() {
    await closeSharedPlaywrightBrowser();
  },
};

export default heavyMediaPlugin;
