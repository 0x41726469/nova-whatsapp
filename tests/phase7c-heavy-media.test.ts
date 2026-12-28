import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import {
  MAX_RMBG_INPUT_BYTES,
  captureWebsiteScreenshot,
  createPlaywrightRouteHandler,
  parseScreenshotArgs,
  preResizeForRmbg,
  removeImageBackground,
  type RouteLike,
} from '../src/plugins/heavy-media/index.js';
import {
  MAX_STICKER_OUTPUT_BYTES,
  convertImageToWebpSticker,
} from '../src/plugins/sticker/index.js';
import {
  SSRFError,
  ssrfSafePinnedFetch,
  validateAndResolvePinnedAddress,
  type DnsLookupFn,
} from '../src/utils/ssrf-guard.js';

describe('Phase 7C — ssrfSafePinnedFetch & Playwright Route Guard', () => {
  it('blocks internal, loopback, metadata, CGNAT, and IPv6 addresses in ssrfSafePinnedFetch', async () => {
    const blockedUrls = [
      'http://127.0.0.1:8080/admin',
      'http://10.0.0.1/',
      'http://172.16.5.4/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.0.1/',
      'http://[::1]/',
      'http://[fc00::1]/',
      'http://[::ffff:127.0.0.1]/',
    ];

    for (const url of blockedUrls) {
      await assert.rejects(() => ssrfSafePinnedFetch(url), SSRFError, `Expected block: ${url}`);
    }

    const dnsRebindLookup: DnsLookupFn = async () => [{ address: '127.0.0.1', family: 4 }];
    await assert.rejects(
      () => ssrfSafePinnedFetch('https://rebind.example.com/', { lookupFn: dnsRebindLookup }),
      SSRFError,
    );
  });

  it('pins validated public DNS IP for socket connection', async () => {
    const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    const resolved = await validateAndResolvePinnedAddress('https://example.com/path', publicDns);
    assert.equal(resolved.pinned.address, '93.184.216.34');
    assert.equal(resolved.pinned.family, 4);
  });

  it('Playwright route guard aborts blocked schemes/SSRF and fulfills safe requests without route.continue()', async () => {
    const actions: Array<{ type: 'abort' | 'fulfill'; url: string; reason?: string }> = [];

    const handler = createPlaywrightRouteHandler({
      pinnedFetchImpl: async (url) => {
        if (url.includes('127.0.0.1') || url.includes('169.254.169.254')) {
          throw new SSRFError('Blocked internal IP');
        }
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from('<html><body>OK</body></html>'),
          finalUrl: url,
          redirectChain: [],
        };
      },
    });

    const invokeRoute = async (url: string): Promise<void> => {
      const route: RouteLike = {
        request: () => ({
          url: () => url,
          method: () => 'GET',
          headers: () => ({}),
        }),
        abort: async (code) => {
          actions.push({ type: 'abort', url, ...(code ? { reason: code } : {}) });
        },
        fulfill: async () => {
          actions.push({ type: 'fulfill', url });
        },
      };
      await handler(route);
    };

    await invokeRoute('file:///etc/passwd');
    await invokeRoute('ws://example.com/socket');
    await invokeRoute('javascript:alert(1)');
    await invokeRoute('http://127.0.0.1/secret');
    await invokeRoute('http://169.254.169.254/latest/meta-data');
    await invokeRoute('https://example.com/');

    assert.equal(actions[0]?.type, 'abort');
    assert.equal(actions[0]?.reason, 'blockedbyclient');
    assert.equal(actions[1]?.type, 'abort');
    assert.equal(actions[2]?.type, 'abort');
    assert.equal(actions[3]?.type, 'abort');
    assert.equal(actions[4]?.type, 'abort');
    assert.equal(actions[5]?.type, 'fulfill');
  });
});

describe('Phase 7C — !removebg & !ss Unit Tests', () => {
  it('pre-resizes images to <= 1280px and rejects > 10 MB inputs', async () => {
    const oversized = Buffer.alloc(MAX_RMBG_INPUT_BYTES + 1);
    await assert.rejects(() => preResizeForRmbg(oversized), /10 MB/);

    const largePng = await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: { r: 40, g: 80, b: 120 } },
    })
      .png()
      .toBuffer();

    const resized = await preResizeForRmbg(largePng, 1280);
    const meta = await sharp(resized).metadata();
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 640);
  });

  it('runs removeImageBackground with model selection, sticker conversion, and error isolation', async () => {
    const samplePng = await sharp({
      create: { width: 100, height: 100, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer();

    let observedModel: string | undefined;
    const resultPng = await removeImageBackground(samplePng, {
      model: 'medium',
      removeBgImpl: async (_blob, cfg) => {
        observedModel = cfg.model;
        return new Blob([new Uint8Array(samplePng)], { type: 'image/png' });
      },
    });

    assert.equal(observedModel, 'medium');
    assert.equal((await sharp(resultPng).metadata()).format, 'png');

    const stickerBuf = await convertImageToWebpSticker(resultPng, {
      packName: 'NOVA',
      author: 'nova-bot',
    });
    assert.ok(stickerBuf.byteLength <= MAX_STICKER_OUTPUT_BYTES);

    await assert.rejects(
      () =>
        removeImageBackground(samplePng, {
          removeBgImpl: async () => {
            throw new Error('ONNX runtime failed');
          },
        }),
      /ONNX runtime failed/,
    );
  });

  it('parses screenshot options and blocks dangerous URLs before launching browser', async () => {
    assert.deepEqual(parseScreenshotArgs(['https://example.com']), {
      url: 'https://example.com',
      mode: 'desktop',
    });
    assert.deepEqual(parseScreenshotArgs(['mobile', 'https://example.com']), {
      url: 'https://example.com',
      mode: 'mobile',
    });
    assert.deepEqual(parseScreenshotArgs(['https://example.com', 'full']), {
      url: 'https://example.com',
      mode: 'full',
    });
    assert.throws(() => parseScreenshotArgs(['full']), /URL is required/);

    await assert.rejects(() => captureWebsiteScreenshot('http://127.0.0.1/'), SSRFError);
    await assert.rejects(() => captureWebsiteScreenshot('file:///etc/passwd'), SSRFError);
  });
});
