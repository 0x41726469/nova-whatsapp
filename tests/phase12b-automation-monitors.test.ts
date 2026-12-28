import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  extractPriceFromHtml,
  normalizeHtmlForChangeMonitor,
  parseRssOrAtomFeed,
  type MonitorFetchFn,
} from '../src/core/automation-monitors.js';
import { AutomationScheduler } from '../src/core/automation-scheduler.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { EmailService, sanitizeEmailHeader, type TlsSocketLike } from '../src/core/email-client.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type {
  CommandLogger,
  GatewayStatus,
  MessagingGateway,
  NormalizedMessage,
} from '../src/core/types.js';
import { permissionMiddleware } from '../src/middleware/builtin.js';
import { automationMonitorsPlugin } from '../src/plugins/automation-monitors/index.js';
import { redactSecrets } from '../src/utils/log-buffer.js';
import { ssrfSafePinnedFetch, type DnsLookupFn } from '../src/utils/ssrf-guard.js';

function createSilentLogger(): CommandLogger {
  const logger: CommandLogger = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    child: () => logger,
  };
  return logger;
}

function createMockGateway(): {
  gateway: MessagingGateway;
  sent: Array<{ chatId: string; text: string }>;
} {
  const sent: Array<{ chatId: string; text: string }> = [];
  const gateway: MessagingGateway = {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      sent.push({ chatId, text });
      return `msg-${sent.length}`;
    },
    onMessage: () => {},
    getStatus: (): GatewayStatus => ({
      connection: 'open',
      connectedAt: new Date(),
      reconnectAttempts: 0,
      botJid: '628000000000@s.whatsapp.net',
    }),
  };
  return { gateway, sent };
}

function makeMsg(
  userNum: string,
  text: string,
  opts?: { isGroup?: boolean },
): NormalizedMessage {
  const isGroup = opts?.isGroup ?? false;
  return {
    id: `msg-${Math.random().toString(36).slice(2, 10)}`,
    chatId: isGroup ? '120363000111@g.us' : `${userNum}@s.whatsapp.net`,
    senderId: `${userNum}@s.whatsapp.net`,
    senderPhoneNumber: userNum,
    senderLid: null,
    senderName: `User ${userNum}`,
    text,
    isGroup,
    isFromMe: false,
    timestamp: Date.now(),
  };
}

class MockTlsSocket extends EventEmitter implements TlsSocketLike {
  public written: string[] = [];
  private readonly responder: (cmd: string, sock: MockTlsSocket) => void;

  constructor(greeting: string, responder: (cmd: string, sock: MockTlsSocket) => void) {
    super();
    this.responder = responder;
    queueMicrotask(() => {
      this.emit('data', Buffer.from(greeting, 'utf8'));
    });
  }

  write(data: string | Buffer): boolean {
    const str = typeof data === 'string' ? data : data.toString('utf8');
    this.written.push(str);
    this.responder(str, this);
    return true;
  }

  end(): void {
    this.emit('end');
  }

  destroy(): void {
    this.emit('close');
  }
}

describe('Phase 12B — Safe RSS/Atom, Web Change & Price Extractors', () => {
  it('parses RSS 2.0 and Atom feeds and rejects DOCTYPE/ENTITY (anti-XXE)', () => {
    assert.throws(
      () =>
        parseRssOrAtomFeed(
          '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><rss><channel><title>X</title></channel></rss>',
        ),
      /DOCTYPE|ENTITY/i,
    );

    const rss = parseRssOrAtomFeed(`
      <rss version="2.0"><channel>
        <title>Tech &amp; News</title>
        <item><title>Item &lt;1&gt;</title><link>https://example.com/1</link><guid>g1</guid></item>
        <item><title>Item 2</title><link>https://example.com/2</link><guid>g2</guid></item>
      </channel></rss>
    `);
    assert.equal(rss.feedTitle, 'Tech & News');
    assert.equal(rss.items.length, 2);
    assert.equal(rss.items[0]?.title, 'Item <1>');

    const atom = parseRssOrAtomFeed(`
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Atom Feed</title>
        <entry>
          <id>atom-1</id>
          <title>Release v2</title>
          <link rel="alternate" href="https://example.com/v2" />
          <updated>2026-05-10T00:00:00Z</updated>
        </entry>
      </feed>
    `);
    assert.equal(atom.feedTitle, 'Atom Feed');
    assert.equal(atom.items[0]?.guid, 'atom-1');
    assert.equal(atom.items[0]?.link, 'https://example.com/v2');
  });

  it('normalizes HTML by ignoring scripts, styles, comments, and whitespace', () => {
    const a = normalizeHtmlForChangeMonitor(`
      <html><head><style>body{color:red}</style><script>const t=123;</script></head>
      <body><!-- build 1 --><h1>Produk Tersedia</h1><p>Stok:   10</p></body></html>
    `);
    const b = normalizeHtmlForChangeMonitor(`
      <html><head><script>const t=99999;</script></head>
      <body><!-- build 2 --><h1>Produk Tersedia</h1>
      <p>Stok: 10</p></body></html>
    `);
    const c = normalizeHtmlForChangeMonitor(`
      <html><body><h1>Produk Tersedia</h1><p>Stok: 0 (Habis)</p></body></html>
    `);

    assert.equal(a.hash, b.hash);
    assert.notEqual(a.hash, c.hash);
  });

  it('extracts prices from JSON-LD, meta tags, and IDR text, and fails soft when absent', () => {
    const ld = extractPriceFromHtml(
      `<script type="application/ld+json">{"@type":"Product","offers":{"price":"1250000","priceCurrency":"IDR"}}</script>`,
    );
    assert.deepEqual(ld, { price: 1250000, currency: 'IDR', source: 'jsonld' });

    const meta = extractPriceFromHtml(
      `<meta property="product:price:amount" content="450.000"><meta property="product:price:currency" content="IDR">`,
    );
    assert.deepEqual(meta, { price: 450000, currency: 'IDR', source: 'meta' });

    const text = extractPriceFromHtml(`<div>Harga Spesial: Rp 1.250.000</div>`);
    assert.deepEqual(text, { price: 1250000, currency: 'IDR', source: 'text' });

    assert.equal(extractPriceFromHtml(`<div>Loading via JS...</div>`), null);
  });
});

describe('Phase 12B — SSRF Guard, Scheduler & MessageHandler Wiring', () => {
  it('blocks private IP, loopback, and metadata URLs on !rss add, !webmon add, !pricemon add', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    manager.register(automationMonitorsPlugin);
    await manager.initializeAll();

    const privateLookup: DnsLookupFn = async () => [{ address: '169.254.169.254', family: 4 }];
    const ssrfFetch: MonitorFetchFn = (url, opts) =>
      ssrfSafePinnedFetch(url, { ...opts, lookupFn: privateLookup });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth,
      registry,
      logger: createSilentLogger(),
      middlewares: [permissionMiddleware],
      userRepository: repos.users,
      rssSubscriptionRepository: repos.rssSubscriptions,
      webChangeMonitorRepository: repos.webChangeMonitors,
      priceMonitorRepository: repos.priceMonitors,
      monitorFetchImpl: ssrfFetch,
    });

    await handler.handle(makeMsg('628222', '!rss add http://127.0.0.1/feed.xml'));
    assert.match(sent.at(-1)?.text ?? '', /SSRF/i);

    await handler.handle(makeMsg('628222', '!webmon add http://192.168.1.1/admin'));
    assert.match(sent.at(-1)?.text ?? '', /SSRF/i);

    await handler.handle(makeMsg('628222', '!pricemon add https://metadata.test/item'));
    assert.match(sent.at(-1)?.text ?? '', /SSRF/i);
  });

  it('runs RSS baseline + max 3 new items, Web Change alert, and Price target alert via AutomationScheduler', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    manager.register(automationMonitorsPlugin);
    await manager.initializeAll();

    let phase = 1;
    const mockFetch: MonitorFetchFn = async (url) => {
      if (url.includes('feed.xml')) {
        const items =
          phase === 1
            ? `<item><title>Old 1</title><guid>old1</guid></item>`
            : [
                `<item><title>New 1</title><guid>n1</guid><link>https://ex.com/1</link></item>`,
                `<item><title>New 2</title><guid>n2</guid><link>https://ex.com/2</link></item>`,
                `<item><title>New 3</title><guid>n3</guid><link>https://ex.com/3</link></item>`,
                `<item><title>New 4</title><guid>n4</guid><link>https://ex.com/4</link></item>`,
                `<item><title>Old 1</title><guid>old1</guid></item>`,
              ].join('');
        return {
          status: 200,
          headers: {},
          body: Buffer.from(`<rss version="2.0"><channel><title>Blog</title>${items}</channel></rss>`),
          finalUrl: url,
          redirectChain: [],
        };
      }
      if (url.includes('status-page')) {
        const body = phase === 1 ? '<h1>Normal</h1>' : '<h1>Maintenance Active</h1>';
        return { status: 200, headers: {}, body: Buffer.from(body), finalUrl: url, redirectChain: [] };
      }
      const price = phase === 1 ? 'Rp 1.500.000' : 'Rp 950.000';
      return { status: 200, headers: {}, body: Buffer.from(`<div>${price}</div>`), finalUrl: url, redirectChain: [] };
    };

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth,
      registry,
      logger: createSilentLogger(),
      middlewares: [permissionMiddleware],
      userRepository: repos.users,
      rssSubscriptionRepository: repos.rssSubscriptions,
      webChangeMonitorRepository: repos.webChangeMonitors,
      priceMonitorRepository: repos.priceMonitors,
      monitorFetchImpl: mockFetch,
    });

    await handler.handle(makeMsg('628222', '!rss add https://example.com/feed.xml 15m'));
    assert.match(sent.at(-1)?.text ?? '', /1 item awal dicatat/i);

    await handler.handle(makeMsg('628222', '!webmon add https://example.com/status-page Status 15m'));
    assert.match(sent.at(-1)?.text ?? '', /Baseline hash/i);

    await handler.handle(makeMsg('628222', '!pricemon add https://example.com/item 1000000 SSD'));
    assert.match(sent.at(-1)?.text ?? '', /Harga baseline: \*IDR 1\.500\.000\*/i);

    // Phase 2: simulate 90 minutes later so all intervals are due
    phase = 2;
    const beforeTick = sent.length;
    const scheduler = new AutomationScheduler({
      rssSubscriptions: repos.rssSubscriptions,
      webChangeMonitors: repos.webChangeMonitors,
      priceMonitors: repos.priceMonitors,
      gateway,
      logger: createSilentLogger(),
      fetchImpl: mockFetch,
    });
    const checked = await scheduler.tick(new Date(Date.now() + 90 * 60_000));
    assert.equal(checked, 3);

    const alerts = sent.slice(beforeTick);
    assert.equal(alerts.length, 3);
    assert.match(alerts[0]?.text ?? '', /New 1[\s\S]*New 3[\s\S]*1 item lainnya/i);
    assert.ok(!alerts[0]?.text.includes('New 4'));
    assert.match(alerts[1]?.text ?? '', /Website Berubah: Status/i);
    assert.match(alerts[2]?.text ?? '', /Price Alert: SSD[\s\S]*950\.000/i);
  });
});

describe('Phase 12B — Email Integration Security & Plugin Discovery', () => {
  it('enforces ownerOnly + DM-only, fail-soft when disabled, anti-CRLF, and secret redaction', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    await manager.loadFromDirectory(resolve('src/plugins'));
    await manager.initializeAll();

    assert.ok(manager.listPlugins().find((p) => p.name === 'automation-monitors'));
    assert.ok(registry.resolve('rss'));
    assert.ok(registry.resolve('webmon'));
    assert.ok(registry.resolve('pricemon'));
    assert.ok(registry.resolve('email'));

    const disabledEmail = new EmailService({
      enabled: false,
      imapHost: '',
      imapPort: 993,
      imapUser: '',
      imapPass: '',
      smtpHost: '',
      smtpPort: 465,
      smtpUser: '',
      smtpPass: '',
      from: '',
      resendApiKey: '',
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth,
      registry,
      logger: createSilentLogger(),
      middlewares: [permissionMiddleware],
      userRepository: repos.users,
      emailService: disabledEmail,
    });

    // Non-owner blocked
    await handler.handle(makeMsg('628222', '!email status'));
    assert.match(sent.at(-1)?.text ?? '', /owner/i);

    // Owner in group blocked (DM-only)
    await handler.handle(makeMsg('628111', '!email status', { isGroup: true }));
    assert.match(sent.at(-1)?.text ?? '', /private chats/i);

    // Owner in DM succeeds cleanly
    await handler.handle(makeMsg('628111', '!email status'));
    assert.match(sent.at(-1)?.text ?? '', /EMAIL_ENABLED=false/i);

    await handler.handle(makeMsg('628111', '!email inbox'));
    assert.match(sent.at(-1)?.text ?? '', /nonaktif/i);

    // Secret redaction check
    const redacted = redactSecrets('EMAIL_SMTP_PASS=super_secret_pw RESEND_API_KEY=re_test123456', [
      'super_secret_pw',
      're_test123456',
    ]);
    assert.ok(!redacted.includes('super_secret_pw'));
    assert.ok(!redacted.includes('re_test123456'));
  });

  it('strips CRLF headers and supports mock Resend send + mock IMAPS inbox read', async () => {
    assert.equal(sanitizeEmailHeader('a@b.com\r\nBcc: evil@x.com'), 'a@b.com Bcc: evil@x.com');

    let capturedPayload: { to?: string[]; subject?: string } = {};
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedPayload = JSON.parse(String(init?.body ?? '{}')) as {
        to?: string[];
        subject?: string;
      };
      return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
    };

    const emailSvc = new EmailService(
      {
        enabled: true,
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapUser: 'me@example.com',
        imapPass: 'secret_imap_pass',
        smtpHost: '',
        smtpPort: 465,
        smtpUser: '',
        smtpPass: '',
        from: 'bot@example.com',
        resendApiKey: 're_secret_123456',
      },
      {
        fetchImpl: mockFetch,
        connectTls: () =>
          new MockTlsSocket('* OK IMAP4rev1 ready\r\n', (cmd, sock) => {
            if (cmd.startsWith('A1 LOGIN')) {
              sock.emit('data', Buffer.from('A1 OK Logged in\r\n'));
            } else if (cmd.startsWith('A2 EXAMINE')) {
              sock.emit('data', Buffer.from('* 1 EXISTS\r\nA2 OK Read-only\r\n'));
            } else if (cmd.startsWith('A3 FETCH')) {
              sock.emit(
                'data',
                Buffer.from(
                  '* 1 FETCH (BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {52}\r\nFrom: boss@ex.com\r\nSubject: Halo\r\nDate: Mon, 11 May 2026\r\n)\r\nA3 OK Done\r\n',
                ),
              );
            }
          }),
      },
    );

    const inbox = await emailSvc.listInbox(5);
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0]?.subject, 'Halo');
    assert.equal(inbox[0]?.from, 'boss@ex.com');

    await assert.rejects(
      () =>
        emailSvc.sendEmail({
          to: 'user@example.com\r\nBcc: attacker@evil.com',
          subject: 'Test',
          body: 'Hi',
        }),
      /tidak valid/i,
    );

    const sendRes = await emailSvc.sendEmail({
      to: 'user@example.com',
      subject: 'Hello\r\nX-Injected: yes',
      body: 'Body ok',
    });
    assert.equal(sendRes.provider, 'resend');
    assert.deepEqual(capturedPayload.to, ['user@example.com']);
    assert.equal(capturedPayload.subject, 'Hello X-Injected: yes');
  });
});
