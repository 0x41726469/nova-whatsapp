import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { CommandRegistry } from '../src/core/command-registry.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type { CommandLogger, MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import { helpPlugin } from '../src/plugins/help/index.js';
import {
  calculateIpv4Subnet,
  checkHttpUrl,
  lookupDns,
  lookupIpInfo,
  type DnsResolverAdapter,
} from '../src/plugins/nettools/index.js';
import {
  MAX_STICKER_INPUT_BYTES,
  MAX_STICKER_OUTPUT_BYTES,
  convertImageToWebpSticker,
  stickerPlugin,
} from '../src/plugins/sticker/index.js';
import {
  MathParseError,
  evaluateMathExpression,
  fetchWeather,
} from '../src/plugins/utility/index.js';
import {
  SSRFError,
  isBlockedIp,
  safeFetchWithRedirects,
  validateSafeUrl,
  type DnsLookupFn,
} from '../src/utils/ssrf-guard.js';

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

describe('Phase 5 — !calc safe math evaluator', () => {
  it('evaluates arithmetic, precedence, parentheses, and functions', () => {
    assert.equal(evaluateMathExpression('2 + 3 * 4'), 14);
    assert.equal(evaluateMathExpression('(2 + 3) * 4'), 20);
    assert.equal(evaluateMathExpression('2 ^ 3 ^ 2'), 512);
    assert.equal(evaluateMathExpression('sqrt(16) + abs(-5)'), 9);
    assert.equal(evaluateMathExpression('round(3.6) + floor(2.9) + ceil(1.1)'), 8);
    assert.ok(Math.abs(evaluateMathExpression('sin(pi / 2) + log(e)') - 2) < 1e-9);
  });

  it('rejects division by zero and dangerous expressions', () => {
    assert.throws(() => evaluateMathExpression('10 / 0'), MathParseError);
    assert.throws(() => evaluateMathExpression('process.exit()'), MathParseError);
    assert.throws(() => evaluateMathExpression('require("fs")'), MathParseError);
    assert.throws(() => evaluateMathExpression('globalThis'), MathParseError);
  });
});

describe('Phase 5 — !subnet IPv4 calculator', () => {
  it('calculates /24, /30, /31, and /32 subnets accurately', () => {
    const s24 = calculateIpv4Subnet('192.168.1.42/24');
    assert.equal(s24.network, '192.168.1.0');
    assert.equal(s24.broadcast, '192.168.1.255');
    assert.equal(s24.subnetMask, '255.255.255.0');
    assert.equal(s24.wildcardMask, '0.0.0.255');
    assert.equal(s24.totalIps, 256);
    assert.equal(s24.usableHosts, 254);
    assert.equal(s24.firstUsable, '192.168.1.1');
    assert.equal(s24.lastUsable, '192.168.1.254');
    assert.equal(s24.classification, 'Private (RFC1918)');

    const s30 = calculateIpv4Subnet('100.64.0.1/30');
    assert.equal(s30.usableHosts, 2);
    assert.equal(s30.classification, 'CGNAT (RFC6598)');

    const s31 = calculateIpv4Subnet('8.8.8.0/31');
    assert.equal(s31.usableHosts, 2);
    assert.equal(s31.firstUsable, '8.8.8.0');
    assert.equal(s31.lastUsable, '8.8.8.1');
    assert.equal(s31.classification, 'Public');

    const s32 = calculateIpv4Subnet('1.1.1.1/32');
    assert.equal(s32.usableHosts, 1);
    assert.equal(s32.firstUsable, '1.1.1.1');
    assert.equal(s32.lastUsable, '1.1.1.1');
  });

  it('rejects invalid CIDR inputs', () => {
    assert.throws(() => calculateIpv4Subnet('999.1.1.1/24'));
    assert.throws(() => calculateIpv4Subnet('192.168.1.1/33'));
    assert.throws(() => calculateIpv4Subnet('192.168.1.1'));
  });
});

describe('Phase 5 — SSRF Guard & !http', () => {
  const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

  it('blocks private, loopback, metadata, CGNAT, IPv6 internal, and non-http schemes', async () => {
    const blockedTargets = [
      'http://127.0.0.1/admin',
      'http://localhost:3000',
      'http://10.1.2.3',
      'http://172.16.0.1',
      'http://192.168.1.1',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.0.1',
      'http://[::1]/',
      'http://[fc00::1]/',
      'http://[::ffff:127.0.0.1]/',
      'file:///etc/passwd',
    ];

    for (const url of blockedTargets) {
      await assert.rejects(() => validateSafeUrl(url, publicDns), SSRFError, `Expected block: ${url}`);
    }

    assert.equal(isBlockedIp('8.8.8.8'), null);
    assert.ok(isBlockedIp('127.0.0.1'));
  });

  it('blocks redirects pointing to internal/private IPs', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1:8080/secret' },
      });

    await assert.rejects(
      () =>
        safeFetchWithRedirects('https://example.com', {
          fetchImpl: mockFetch,
          lookupFn: publicDns,
        }),
      SSRFError,
    );
  });

  it('allows safe public URLs in !http check', async () => {
    const res = await checkHttpUrl('https://example.com', {
      lookupFn: publicDns,
      fetchImpl: async () =>
        new Response(null, {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'text/html' },
        }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.contentType, 'text/html');
  });
});

describe('Phase 5 — !dns, !ip, and !weather', () => {
  it('resolves DNS records via resolver and validates domain names', async () => {
    const mockResolver: DnsResolverAdapter = {
      resolve4: async () => ['93.184.216.34'],
      resolve6: async () => ['2606:2800:220:1:248:1893:25c8:1946'],
      resolveMx: async () => [{ exchange: 'mail.example.com', priority: 10 }],
      resolveTxt: async () => [['v=spf1 -all']],
      resolveCname: async () => ['alias.example.com'],
      resolveNs: async () => ['ns1.example.com'],
      resolveSoa: async () => ({
        nsname: 'ns1.example.com',
        hostmaster: 'admin.example.com',
        serial: 1,
        refresh: 3600,
        retry: 600,
        expire: 86400,
        minttl: 300,
      }),
    };

    const aRes = await lookupDns('example.com', 'A', mockResolver);
    assert.deepEqual(aRes.records, ['93.184.216.34']);

    const mxRes = await lookupDns('example.com', 'MX', mockResolver);
    assert.deepEqual(mxRes.records, ['10 mail.example.com']);

    await assert.rejects(() => lookupDns('not a domain!', 'A', mockResolver), /Invalid domain/);
  });

  it('classifies private IP locally without external fetch and queries public IP via fetch', async () => {
    let fetchCalled = false;
    const localInfo = await lookupIpInfo('192.168.10.5', async () => {
      fetchCalled = true;
      throw new Error('Should not fetch');
    });
    assert.equal(localInfo.isPublic, false);
    assert.equal(fetchCalled, false);

    const publicInfo = await lookupIpInfo('8.8.8.8', async () =>
      new Response(
        JSON.stringify({
          success: true,
          ip: '8.8.8.8',
          country: 'United States',
          region: 'California',
          city: 'Mountain View',
          connection: { asn: 15169, org: 'Google LLC', isp: 'Google LLC' },
        }),
        { status: 200 },
      ),
    );
    assert.equal(publicInfo.isPublic, true);
    assert.equal(publicInfo.asn, 15169);
    assert.equal(publicInfo.country, 'United States');
  });

  it('fetches weather from Open-Meteo and rejects invalid schemas', async () => {
    const weather = await fetchWeather('Jakarta', async (url) => {
      if (String(url).includes('geocoding-api')) {
        return new Response(
          JSON.stringify({
            results: [{ name: 'Jakarta', country: 'Indonesia', latitude: -6.2, longitude: 106.8 }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          current: {
            temperature_2m: 31.5,
            relative_humidity_2m: 72,
            apparent_temperature: 35,
            wind_speed_10m: 11,
            weather_code: 2,
          },
        }),
        { status: 200 },
      );
    });

    assert.equal(weather.location, 'Jakarta, Indonesia');
    assert.equal(weather.temperatureC, 31.5);
    assert.equal(weather.condition, 'Partly cloudy');

    await assert.rejects(
      () => fetchWeather('Nowhere', async () => new Response(JSON.stringify({ results: 'invalid' }), { status: 200 })),
      /Invalid geocoding response/,
    );
    await assert.rejects(
      () => fetchWeather('Nowhere', async () => new Response(JSON.stringify({}), { status: 200 })),
      /City "Nowhere" not found/,
    );
  });
});

describe('Phase 5 — !help dynamic menu & !sticker', () => {
  it('filters disabled plugins and owner-only commands for non-owners in !help', async () => {
    const replies: string[] = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'status',
        description: 'owner status',
        permission: 'owner',
        async execute() {},
      },
      'core',
    );
    registry.register(
      {
        name: 'ping',
        description: 'public ping',
        permission: 'public',
        async execute() {},
      },
      'core',
    );

    const manager = new PluginManager({ registry, logger: createNoopLogger() });
    manager.register(helpPlugin);
    manager.register({
      name: 'disabledmod',
      version: '1.0.0',
      description: 'disabled',
      defaultEnabled: false,
      defaultConfig: {},
      commands: [{ name: 'hidden', description: 'hidden', async execute() {} }],
    });
    await manager.initializeAll();

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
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
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628999999999'], ownerLids: [] }),
      registry,
      pluginController: manager,
      logger: createNoopLogger(),
    });

    await handler.handle(makeMessage('!help'));
    assert.match(replies[0] ?? '', /!ping/);
    assert.doesNotMatch(replies[0] ?? '', /!status/);
    assert.doesNotMatch(replies[0] ?? '', /!hidden/);

    await handler.handle(
      makeMessage('!help', {
        senderId: '628999999999@s.whatsapp.net',
        senderPhoneNumber: '628999999999',
      }),
    );
    assert.match(replies[1] ?? '', /!status/);
  });

  it('converts a PNG image buffer to a 512x512 WebP sticker and enforces size limits', async () => {
    const samplePng = await sharp({
      create: {
        width: 100,
        height: 60,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const webpBuffer = await convertImageToWebpSticker(samplePng);
    const meta = await sharp(webpBuffer).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.width, 512);
    assert.equal(meta.height, 512);
    assert.ok(webpBuffer.byteLength <= MAX_STICKER_OUTPUT_BYTES);

    const oversized = Buffer.alloc(MAX_STICKER_INPUT_BYTES + 1);
    await assert.rejects(() => convertImageToWebpSticker(oversized), /10 MB/);

    // Verify stickerPlugin sends sticker via gateway and rejects video/GIF
    const stickersSent: Buffer[] = [];
    const textReplies: string[] = [];
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createNoopLogger() });
    manager.register(stickerPlugin);
    await manager.initializeAll();

    const gateway: MessagingGateway = {
      async start() {},
      async stop() {},
      async sendText(_chatId, text) {
        textReplies.push(text);
        return 't1';
      },
      async sendSticker(_chatId, buf) {
        stickersSent.push(buf);
        return 's1';
      },
      onMessage() {},
      getStatus: () => ({
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: 'bot@s.whatsapp.net',
      }),
    };

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      logger: createNoopLogger(),
    });

    await handler.handle(
      makeMessage('!sticker', {
        hasImage: true,
        downloadImage: async () => samplePng,
      }),
    );
    assert.equal(stickersSent.length, 1);

    await handler.handle(makeMessage('!s'));
    assert.match(textReplies[0] ?? '', /Send an image\/GIF\/short video/i);
  });
});
