import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type { CommandLogger, MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import { UptimeScheduler } from '../src/core/uptime-scheduler.js';
import {
  buildPingArgs,
  buildTracerouteArgs,
  checkSslCertificate,
  checkTcpPorts,
  lookupAsnInfo,
  lookupWhoisRdap,
  parsePingOutput,
  parsePortList,
  parseSslCertificateSummary,
  parseTracerouteOutput,
  runNetworkPing,
  sanitizeHttpHeaders,
  validateNetworkTarget,
} from '../src/plugins/nettools/diagnostics.js';
import { checkHttpUrl, nettoolsPlugin } from '../src/plugins/nettools/index.js';
import { SSRFError, type DnsLookupFn } from '../src/utils/ssrf-guard.js';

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

function makeMessage(text: string, phone = '628111111111'): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2)}`,
    chatId: `${phone}@s.whatsapp.net`,
    senderId: `${phone}@s.whatsapp.net`,
    senderPhoneNumber: phone,
    senderLid: null,
    senderName: 'Tester',
    text,
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
  };
}

describe('Phase 8A — Target Validation & Anti-SSRF', () => {
  const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

  it('rejects flag injection, spaces, shell metacharacters, and private/metadata IPs', async () => {
    const badTargets = [
      '-n',
      '-c 1 8.8.8.8',
      '8.8.8.8;id',
      'example.com && ls',
      '127.0.0.1',
      '10.0.0.1',
      '169.254.169.254',
      '::1',
      'localhost',
    ];

    for (const target of badTargets) {
      await assert.rejects(
        () => validateNetworkTarget(target, { allowPrivate: false, lookupFn: publicDns }),
        Error,
        `Expected reject: ${target}`,
      );
    }

    const ok = await validateNetworkTarget('example.com', { allowPrivate: false, lookupFn: publicDns });
    assert.equal(ok.resolvedIp, '93.184.216.34');
  });
});

describe('Phase 8A — !whois (RDAP), !ssl, !http Headers, & !asn', () => {
  it('queries rdap.org for .com and rdap.pandi.id for .id, and handles 404/redaction', async () => {
    const urlsCalled: string[] = [];
    const comRes = await lookupWhoisRdap('example.com', {
      bypassCache: true,
      pinnedFetchImpl: async (url) => {
        urlsCalled.push(url);
        return {
          status: 200,
          headers: {},
          finalUrl: url,
          redirectChain: [],
          body: Buffer.from(
            JSON.stringify({
              ldhName: 'EXAMPLE.COM',
              status: ['client transfer prohibited'],
              events: [{ eventAction: 'expiration', eventDate: '2028-08-13T04:00:00Z' }],
              nameservers: [{ ldhName: 'NS1.EXAMPLE.COM' }],
              secureDNS: { delegationSigned: true },
              entities: [
                {
                  roles: ['registrar'],
                  vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar']]],
                },
              ],
              notices: [{ title: 'REDACTED FOR PRIVACY' }],
            }),
          ),
        };
      },
    });

    assert.match(urlsCalled[0]!, /rdap\.org\/domain\/example\.com/);
    assert.equal(comRes.registrar, 'Example Registrar');
    assert.equal(comRes.privacyRedacted, true);
    assert.equal(comRes.dnssecSigned, true);

    await lookupWhoisRdap('contoh.id', {
      bypassCache: true,
      pinnedFetchImpl: async (url) => {
        urlsCalled.push(url);
        return {
          status: 200,
          headers: {},
          finalUrl: url,
          redirectChain: [],
          body: Buffer.from(JSON.stringify({ ldhName: 'contoh.id', status: ['active'] })),
        };
      },
    });
    assert.match(urlsCalled[1]!, /rdap\.pandi\.id\/rdap\/domain\/contoh\.id/);

    await assert.rejects(
      () =>
        lookupWhoisRdap('missing-domain-xyz.com', {
          bypassCache: true,
          pinnedFetchImpl: async (url) => ({
            status: 404,
            headers: {},
            finalUrl: url,
            redirectChain: [],
            body: Buffer.from('Not Found'),
          }),
        }),
      /not found/i,
    );
  });

  it('parses SSL certificate expiry warnings and enforces SSRF block', async () => {
    const now = Date.parse('2026-06-01T00:00:00Z');
    const soon = parseSslCertificateSummary(
      'example.com',
      443,
      {
        subject: { CN: 'example.com' },
        issuer: { O: "Let's Encrypt" },
        subjectaltname: 'DNS:example.com, DNS:www.example.com',
        valid_from: 'May  1 00:00:00 2026 GMT',
        valid_to: 'Jun 10 00:00:00 2026 GMT',
      },
      { tlsProtocol: 'TLSv1.3', cipherName: 'TLS_AES_256_GCM_SHA384', authorized: true, nowMs: now },
    );

    assert.equal(soon.daysRemaining, 9);
    assert.equal(soon.isExpiringSoon, true);
    assert.equal(soon.isExpired, false);
    assert.deepEqual(soon.sans, ['example.com', 'www.example.com']);

    await assert.rejects(() => checkSslCertificate('127.0.0.1:443', { allowPrivate: false }), SSRFError);
  });

  it('sanitizes HTTP headers and redacts set-cookie/authorization', async () => {
    const sanitized = sanitizeHttpHeaders({
      server: 'nginx',
      'set-cookie': 'session=secret123; HttpOnly',
      authorization: 'Bearer topsecret',
      'content-type': 'text/html',
    });
    assert.ok(sanitized.includes('set-cookie: [REDACTED]'));
    assert.ok(sanitized.includes('authorization: [REDACTED]'));
    assert.ok(sanitized.includes('server: nginx'));

    const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    const httpRes = await checkHttpUrl('https://example.com', {
      lookupFn: publicDns,
      fetchImpl: async () =>
        new Response(null, {
          status: 200,
          headers: { 'content-type': 'text/html', 'set-cookie': 'sid=abc' },
        }),
    });
    assert.equal(httpRes.online, true);
    assert.ok(httpRes.sanitizedHeaders.includes('set-cookie: [REDACTED]'));
  });

  it('looks up ASN via RIPEstat (including IP->ASN) and falls back to RDAP', async () => {
    const asnRes = await lookupAsnInfo('8.8.8.8', {
      bypassCache: true,
      pinnedFetchImpl: async (url) => {
        if (url.includes('network-info')) {
          return {
            status: 200,
            headers: {},
            finalUrl: url,
            redirectChain: [],
            body: Buffer.from(JSON.stringify({ data: { asns: ['15169'] } })),
          };
        }
        if (url.includes('as-overview')) {
          return {
            status: 200,
            headers: {},
            finalUrl: url,
            redirectChain: [],
            body: Buffer.from(
              JSON.stringify({ data: { holder: 'GOOGLE', announced: true } }),
            ),
          };
        }
        return {
          status: 200,
          headers: {},
          finalUrl: url,
          redirectChain: [],
          body: Buffer.from(
            JSON.stringify({
              data: {
                prefixes: [{ prefix: '8.8.8.0/24' }],
                latest_time: '2026-12-26T00:00:00',
              },
            }),
          ),
        };
      },
    });
    assert.equal(asnRes.asn, 'AS15169');
    assert.equal(asnRes.holder, 'GOOGLE');
    assert.equal(asnRes.source, 'ripestat');
    assert.deepEqual(asnRes.samplePrefixes, ['8.8.8.0/24']);

    const fallbackRes = await lookupAsnInfo('AS13335', {
      bypassCache: true,
      pinnedFetchImpl: async (url) => {
        if (url.includes('stat.ripe.net')) {
          return { status: 503, headers: {}, finalUrl: url, redirectChain: [], body: Buffer.from('') };
        }
        return {
          status: 200,
          headers: {},
          finalUrl: url,
          redirectChain: [],
          body: Buffer.from(JSON.stringify({ handle: 'AS13335', name: 'CLOUDFLARENET' })),
        };
      },
    });
    assert.equal(fallbackRes.source, 'rdap');
    assert.equal(fallbackRes.holder, 'CLOUDFLARENET');
  });
});

describe('Phase 8A — !ping, !trace, & !port', () => {
  it('parses Windows and Linux ping outputs and builds safe execFile args', async () => {
    const winParsed = parsePingOutput(
      'Packets: Sent = 3, Received = 3, Lost = 0 (0% loss),\nMinimum = 10ms, Maximum = 15ms, Average = 12ms',
      'win32',
    );
    assert.equal(winParsed.packetLossPct, '0%');
    assert.equal(winParsed.avgMs, '12ms');

    const linuxParsed = parsePingOutput(
      '3 packets transmitted, 3 received, 0% packet loss, time 2003ms\nrtt min/avg/max/mdev = 10.1/12.3/15.2/1.5 ms',
      'linux',
    );
    assert.equal(linuxParsed.packetLossPct, '0%');
    assert.equal(linuxParsed.avgMs, '12.3ms');

    assert.deepEqual(buildPingArgs('8.8.8.8', 'win32').args, ['-n', '3', '-w', '2000', '8.8.8.8']);
    assert.deepEqual(buildTracerouteArgs('8.8.8.8', 'linux').args, ['-n', '-m', '15', '-w', '2', '8.8.8.8']);

    const traceLines = parseTracerouteOutput(
      Array.from({ length: 30 }, (_, i) => `${i + 1}  1.2.3.${i + 1}  5 ms`).join('\n'),
      20,
    );
    assert.equal(traceLines.length, 20);

    const pingRes = await runNetworkPing('8.8.8.8', {
      allowPrivate: false,
      platform: 'win32',
      execImpl: async () => ({
        stdout: 'Packets: Sent = 3, Received = 3, Lost = 0 (0% loss),\nMinimum = 5ms, Maximum = 8ms, Average = 6ms',
        stderr: '',
      }),
    });
    assert.equal(pingRes.avgMs, '6ms');
  });

  it('enforces max 5 ports, rejects ranges, and checks local TCP listener', async () => {
    assert.deepEqual(parsePortList('80, 443, 80'), [80, 443]);
    assert.throws(() => parsePortList('1-100'), /ranges/i);
    assert.throws(() => parsePortList('21,22,25,80,443,8080'), /between 1 and 5/i);

    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as net.AddressInfo;

    try {
      const check = await checkTcpPorts('127.0.0.1', [address.port], {
        allowPrivate: true,
        timeoutMs: 1000,
      });
      assert.equal(check.results[0]?.status, 'OPEN');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Phase 8A — !monitor & UptimeScheduler', () => {
  it('alerts only on state transitions and enforces monitor ownership', async () => {
    const repos = createInMemoryRepositories();
    const alerts: string[] = [];
    let currentUp = true;

    const gateway: MessagingGateway = {
      async start() {},
      async stop() {},
      async sendText(_chatId, text) {
        alerts.push(text);
        return 'id';
      },
      onMessage() {},
      getStatus: () => ({
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: 'bot@s.whatsapp.net',
      }),
    };

    const user = await repos.users.upsertMinimalUser({
      phoneNumber: '628777',
      lid: null,
      displayName: 'MonitorOwner',
      role: 'user',
    });
    assert.ok(user);

    const monitor = await repos.uptimeMonitors.createMonitor({
      userId: user.id,
      chatId: '628777@s.whatsapp.net',
      target: 'https://example.com',
      intervalMinutes: 5,
    });

    const scheduler = new UptimeScheduler({
      repository: repos.uptimeMonitors,
      gateway,
      logger: createNoopLogger(),
      sendDelayMs: 0,
      checkFn: async () =>
        currentUp
          ? { status: 'up', statusCode: 200, latencyMs: 40, error: null }
          : { status: 'down', statusCode: 503, latencyMs: 120, error: 'HTTP 503' },
    });

    // Tick 1: unknown -> up (no alert)
    await scheduler.tick();
    assert.equal(alerts.length, 0);

    // Force due again: up -> down (alert!)
    await repos.uptimeMonitors.setActive(monitor.id, true);
    currentUp = false;
    await scheduler.tick();
    assert.equal(alerts.length, 1);
    assert.match(alerts[0]!, /DOWN/);

    // Force due again: down -> up (recovery alert!)
    await repos.uptimeMonitors.setActive(monitor.id, true);
    currentUp = true;
    await scheduler.tick();
    assert.equal(alerts.length, 2);
    assert.match(alerts[1]!, /RECOVERED/);

    // Ownership check via MessageHandler
    const replies: string[] = [];
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createNoopLogger() });
    manager.register(nettoolsPlugin);
    await manager.initializeAll();

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: {
        ...gateway,
        async sendText(_chatId, text) {
          replies.push(text);
          return 'id';
        },
      },
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      userRepository: repos.users,
      uptimeMonitorRepository: repos.uptimeMonitors,
      logger: createNoopLogger(),
    });

    await handler.handle(makeMessage(`!monitor remove ${monitor.id.slice(0, 8)}`, '628999'));
    assert.match(replies[0] ?? '', /not found/i);

    await handler.handle(makeMessage(`!monitor remove ${monitor.id.slice(0, 8)}`, '628777'));
    assert.match(replies[1] ?? '', /removed/i);
  });
});
