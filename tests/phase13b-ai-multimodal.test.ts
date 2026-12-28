import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { AIRouter } from '../src/core/ai.js';
import {
  AIMultimodalService,
  detectAudioMime,
  detectImageMime,
  extractPlainTextDocument,
  isPdfBuffer,
  MAX_VISION_IMAGE_BYTES,
} from '../src/core/ai-multimodal.js';
import { AIQuotaTracker } from '../src/core/ai-session.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type {
  CommandLogger,
  DownloadedMedia,
  GatewayStatus,
  MessagingGateway,
  NormalizedMessage,
} from '../src/core/types.js';
import { permissionMiddleware } from '../src/middleware/builtin.js';
import { aiMultimodalPlugin } from '../src/plugins/ai-multimodal/index.js';
import { ssrfSafePinnedFetch, type DnsLookupFn } from '../src/utils/ssrf-guard.js';

const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]);
const FAKE_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const FAKE_OGG = Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00', 'ascii');
const FAKE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT (Laporan Keuangan 2026) Tj ET\nendstream\nendobj\n%%EOF',
  'latin1',
);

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
  images: Array<{ chatId: string; caption?: string }>;
  audios: Array<{ chatId: string; mimeType: string; ptt?: boolean }>;
} {
  const sent: Array<{ chatId: string; text: string }> = [];
  const images: Array<{ chatId: string; caption?: string }> = [];
  const audios: Array<{ chatId: string; mimeType: string; ptt?: boolean }> = [];
  const gateway: MessagingGateway = {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      sent.push({ chatId, text });
      return `msg-${sent.length}`;
    },
    sendImage: async (chatId, _buf, opts) => {
      images.push({ chatId, ...(opts?.caption ? { caption: opts.caption } : {}) });
      return `img-${images.length}`;
    },
    sendAudio: async (chatId, _buf, opts) => {
      audios.push({
        chatId,
        mimeType: opts.mimetype,
        ...(opts.ptt !== undefined ? { ptt: opts.ptt } : {}),
      });
      return `aud-${audios.length}`;
    },
    onMessage: () => {},
    getStatus: (): GatewayStatus => ({
      connection: 'open',
      connectedAt: new Date(),
      reconnectAttempts: 0,
      botJid: '628000000000@s.whatsapp.net',
    }),
  };
  return { gateway, sent, images, audios };
}

function makeMsg(
  userNum: string,
  text: string,
  media?: DownloadedMedia,
): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 10)}`,
    chatId: `${userNum}@s.whatsapp.net`,
    senderId: `${userNum}@s.whatsapp.net`,
    senderPhoneNumber: userNum,
    senderLid: null,
    senderName: `User ${userNum}`,
    text,
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
    ...(media ? { downloadMedia: async () => media } : {}),
  };
}

describe('Phase 13B — Magic Bytes, Size Limits & SSRF Guard', () => {
  it('validates image/PDF/audio magic bytes and rejects fake or oversized buffers', async () => {
    assert.equal(detectImageMime(FAKE_PNG), 'image/png');
    assert.equal(detectImageMime(FAKE_JPG), 'image/jpeg');
    assert.equal(detectImageMime(Buffer.from('not an image at all')), null);
    assert.equal(isPdfBuffer(FAKE_PDF), true);
    assert.equal(isPdfBuffer(Buffer.from('<html>not pdf</html>')), false);
    assert.equal(detectAudioMime(FAKE_OGG), 'audio/ogg');
    assert.equal(detectAudioMime(Buffer.from('plain text')), null);

    const extracted = extractPlainTextDocument(FAKE_PDF, 'laporan.pdf', 'application/pdf');
    assert.equal(extracted.isPdf, true);
    assert.match(extracted.text, /Laporan Keuangan 2026/);

    const svc = new AIMultimodalService({
      geminiApiKey: 'key',
      geminiBaseUrl: 'https://example.com',
      geminiDefaultModel: 'gemini-2.5-flash',
      visionModel: '',
    });

    await assert.rejects(
      () => svc.analyzeImage(Buffer.from('fake png payload'), 'describe'),
      /magic bytes/i,
    );
    await assert.rejects(
      () => svc.analyzeImage(Buffer.alloc(MAX_VISION_IMAGE_BYTES + 1), 'describe'),
      /melebihi batas/i,
    );
  });

  it('blocks internal SSRF URLs returned by an image generation provider', async () => {
    const privateLookup: DnsLookupFn = async () => [{ address: '169.254.169.254', family: 4 }];
    const svc = new AIMultimodalService(
      {
        geminiApiKey: '',
        geminiBaseUrl: '',
        geminiDefaultModel: '',
        visionModel: '',
        imageGen: {
          enabled: true,
          apiKey: 'img_secret_123456',
          baseUrl: 'https://api.example.com/v1',
          model: 'gpt-image-1',
        },
      },
      {
        fetchImpl: async () =>
          new Response(JSON.stringify({ data: [{ url: 'http://169.254.169.254/latest/meta-data' }] }), {
            status: 200,
          }),
        pinnedFetchImpl: (url, opts) => ssrfSafePinnedFetch(url, { ...opts, lookupFn: privateLookup }),
      },
    );

    await assert.rejects(() => svc.generateImage('a cat'), /blocked|SSRF/i);
  });
});

describe('Phase 13B — Multimodal Commands, Quota, Untrusted Wrapper & Wiring', () => {
  it('executes !vision, !ocr, !docai, !pdfsum, !stt --ask, !tts, !imagine and enforces media quota', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent, images, audios } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    await manager.loadFromDirectory(resolve('src/plugins'));
    await manager.initializeAll();

    assert.ok(registry.resolve('vision'));
    assert.ok(registry.resolve('ocr'));
    assert.ok(registry.resolve('docai'));
    assert.ok(registry.resolve('pdfsum'));
    assert.ok(registry.resolve('stt'));
    assert.ok(registry.resolve('tts'));
    assert.ok(registry.resolve('imagine'));

    const capturedPrompts: string[] = [];
    const mockAi: AIRouter = {
      isEnabled: () => true,
      listConfiguredProviders: () => ['groq'],
      getDefaultTarget: () => ({ provider: 'groq', model: 'llama-3.3' }),
      resolveTarget: () => ({ provider: 'groq', model: 'llama-3.3' }),
      listModels: async () => [],
      generate: async (req) => {
        capturedPrompts.push(req.messages[req.messages.length - 1]?.content ?? '');
        return { text: 'Ringkasan AI aman.', provider: 'groq', model: 'llama-3.3' };
      },
    };

    const multimodalSvc = new AIMultimodalService(
      {
        geminiApiKey: 'AIzaTestKey1234567890',
        geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        geminiDefaultModel: 'gemini-2.5-flash',
        visionModel: '',
        stt: {
          apiKey: 'gsk_test_1234567890',
          baseUrl: 'https://api.groq.com/openai/v1',
          model: 'whisper-large-v3-turbo',
        },
        tts: {
          apiKey: 'sk-tts-secret-123456',
          baseUrl: 'https://api.openai.com/v1',
          model: 'tts-1',
          voice: 'alloy',
        },
        imageGen: {
          enabled: true,
          apiKey: 'sk-img-secret-123456',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-image-1',
        },
      },
      {
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes(':generateContent')) {
            return new Response(
              JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'Ini adalah gambar/OCR hasil mock.' }] } }],
              }),
              { status: 200 },
            );
          }
          if (url.includes('/audio/transcriptions')) {
            return new Response(JSON.stringify({ text: 'Halo NOVA apa kabar' }), { status: 200 });
          }
          if (url.includes('/audio/speech')) {
            return new Response(Buffer.from('ID3mockmp3audio'), { status: 200 });
          }
          if (url.includes('/images/generations')) {
            return new Response(
              JSON.stringify({ data: [{ b64_json: FAKE_PNG.toString('base64') }] }),
              { status: 200 },
            );
          }
          return new Response('not found', { status: 404 });
        },
        runFfmpegImpl: async () => {
          throw new Error('ffmpeg mock skip -> fallback mp3');
        },
        runFfprobeImpl: async () => ({ format: { duration: '5' }, streams: [] }),
      },
    );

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
      aiRouter: mockAi,
      aiMediaQuotaTracker: new AIQuotaTracker(6),
      aiMultimodalService: multimodalSvc,
    });

    // Owner runs all 7 commands (exempt from quota)
    await handler.handle(makeMsg('628111', '!vision Apa ini?', { buffer: FAKE_PNG, mimeType: 'image/png', kind: 'image' }));
    assert.match(sent.at(-1)?.text ?? '', /gambar\/OCR/i);

    await handler.handle(makeMsg('628111', '!ocr', { buffer: FAKE_PNG, mimeType: 'image/png', kind: 'image' }));
    assert.match(sent.at(-1)?.text ?? '', /Hasil OCR/i);

    await handler.handle(
      makeMsg('628111', '!docai Cek isi', {
        buffer: Buffer.from('Catatan rapat penting.'),
        mimeType: 'text/plain',
        kind: 'document',
        fileName: 'notes.txt',
      }),
    );
    assert.match(sent.at(-1)?.text ?? '', /Analisis Dokumen/i);

    await handler.handle(
      makeMsg('628111', '!pdfsum', {
        buffer: FAKE_PDF,
        mimeType: 'application/pdf',
        kind: 'document',
        fileName: 'lap.pdf',
      }),
    );
    assert.match(sent.at(-1)?.text ?? '', /Ringkasan PDF/i);

    await handler.handle(makeMsg('628111', '!stt --ask', { buffer: FAKE_OGG, mimeType: 'audio/ogg', kind: 'audio' }));
    assert.match(sent.at(-1)?.text ?? '', /Halo NOVA apa kabar[\s\S]*Ringkasan AI aman/i);

    await handler.handle(makeMsg('628111', '!tts Halo dunia'));
    assert.equal(audios.length, 1);

    await handler.handle(makeMsg('628111', '!imagine robot lucu'));
    assert.equal(images.length, 1);

    // Verify untrusted wrapper used in docai, pdfsum, stt --ask
    assert.ok(capturedPrompts.every((p) => p.includes('<untrusted_content>')));

    // Regular user hits media quota after 6 calls
    for (let i = 0; i < 6; i++) {
      await handler.handle(makeMsg('628222', '!tts halo'));
    }
    await handler.handle(makeMsg('628222', '!tts ke-7'));
    assert.match(sent.at(-1)?.text ?? '', /Batas kuota AI media/i);
  });

  it('fails soft with friendly message when TTS / Image Gen are unconfigured', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    manager.register(aiMultimodalPlugin);
    await manager.initializeAll();

    const unconfiguredSvc = new AIMultimodalService({
      geminiApiKey: '',
      geminiBaseUrl: '',
      geminiDefaultModel: '',
      visionModel: '',
      imageGen: { enabled: false, apiKey: '', baseUrl: '', model: '' },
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
      aiMultimodalService: unconfiguredSvc,
    });

    await handler.handle(makeMsg('628222', '!tts halo'));
    assert.match(sent.at(-1)?.text ?? '', /belum dikonfigurasi/i);

    await handler.handle(makeMsg('628222', '!imagine kucing'));
    assert.match(sent.at(-1)?.text ?? '', /AI_IMAGE_ENABLED=false/i);
  });
});

describe('Phase 13B — Multi-Provider Vision/OCR & PDF Fallback Chains', () => {
  it('falls back across Gemini -> OpenRouter free -> NVIDIA/DashScope without sending foreign AI_VISION_MODEL to Gemini', async () => {
    const calls: Array<{ url: string; model?: string }> = [];
    const svc = new AIMultimodalService(
      {
        geminiApiKey: 'AIzaTestSecretKey123456',
        geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        geminiDefaultModel: '',
        visionModel: 'qwen4-max', // foreign model must NOT be sent to Gemini
        allowPaidMultimodal: false,
        openrouter: {
          apiKey: 'sk-or-test-123456',
          baseUrl: 'https://openrouter.ai/api/v1',
        },
        nvidia: {
          apiKey: 'nvapi-test-123456',
          baseUrl: 'https://integrate.api.nvidia.com/v1',
        },
        dashscope: {
          apiKey: 'sk-ds-test-123456',
          baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        },
      },
      {
        fetchImpl: async (input, init) => {
          const url = String(input);
          const body = init?.body ? (JSON.parse(String(init.body)) as { model?: string }) : {};
          calls.push({ url, ...(body.model ? { model: body.model } : {}) });

          if (url.includes('generativelanguage.googleapis.com')) {
            return new Response('quota exceeded', { status: 429 });
          }
          if (url.includes('openrouter.ai') && body.model === 'nvidia/nemotron-3.5-super-vl:free') {
            return new Response('upstream error', { status: 503 });
          }
          if (
            url.includes('openrouter.ai') &&
            body.model === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'
          ) {
            return new Response(
              JSON.stringify({ choices: [{ message: { content: 'Fallback OpenRouter omni OK' } }] }),
              { status: 200 },
            );
          }
          return new Response('unexpected', { status: 500 });
        },
      },
    );

    const res = await svc.analyzeImage(FAKE_PNG, 'Apa isi gambar ini?');
    assert.equal(res.provider, 'openrouter');
    assert.equal(res.model, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free');
    assert.equal(res.text, 'Fallback OpenRouter omni OK');

    // Gemini must use gemini-3.5-flash-lite (NOT gemini-2.5-flash and NOT qwen4-max)
    assert.match(calls[0]?.url ?? '', /gemini-3\.5-flash-lite:generateContent/);
    assert.ok(!calls[0]?.url.includes('gemini-2.5-flash'));
    assert.ok(!calls[0]?.url.includes('qwen4-max'));
  });

  it('skips paid OpenRouter models when AI_ALLOW_PAID_MULTIMODAL=false and tries them when true', async () => {
    const modelsTriedFalse: string[] = [];
    const baseCfg = {
      geminiApiKey: '',
      geminiBaseUrl: '',
      geminiDefaultModel: '',
      openrouter: {
        apiKey: 'sk-or-secret-999999',
        baseUrl: 'https://openrouter.ai/api/v1',
      },
    };

    const svcNoPaid = new AIMultimodalService(
      { ...baseCfg, allowPaidMultimodal: false },
      {
        fetchImpl: async (_input, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
          if (body.model) modelsTriedFalse.push(body.model);
          return new Response('rate limit', { status: 429 });
        },
      },
    );

    await assert.rejects(() => svcNoPaid.extractOcrText(FAKE_PNG), (err: Error) => {
      assert.match(err.message, /openrouter\/nvidia\/nemotron-3\.5-super-vl:free/);
      assert.ok(!err.message.includes('sk-or-secret-999999'));
      return true;
    });
    assert.ok(!modelsTriedFalse.includes('google/gemma-4-26b-a4b-it'));

    const modelsTriedTrue: string[] = [];
    const svcPaid = new AIMultimodalService(
      { ...baseCfg, allowPaidMultimodal: true },
      {
        fetchImpl: async (_input, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
          if (body.model) modelsTriedTrue.push(body.model);
          if (body.model === 'google/gemma-4-26b-a4b-it') {
            return new Response(
              JSON.stringify({ choices: [{ message: { content: 'OCR Paid Gemma OK' } }] }),
              { status: 200 },
            );
          }
          return new Response('fail free', { status: 503 });
        },
      },
    );

    const paidRes = await svcPaid.extractOcrText(FAKE_PNG);
    assert.equal(paidRes.model, 'google/gemma-4-26b-a4b-it');
    assert.ok(modelsTriedTrue.includes('google/gemma-4-26b-a4b-it'));
  });

  it('falls back compressed PDF from Gemini 429 to OpenRouter cloudflare-ai file-parser', async () => {
    const compressedPdf = Buffer.from('%PDF-1.5\n%compressed-no-literal-text\n%%EOF', 'latin1');
    let capturedOrBody: Record<string, unknown> = {};

    const svc = new AIMultimodalService(
      {
        geminiApiKey: 'AIzaTestKey123456',
        geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        geminiDefaultModel: '',
        openrouter: {
          apiKey: 'sk-or-test-123456',
          baseUrl: 'https://openrouter.ai/api/v1',
        },
      },
      {
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.includes('generativelanguage.googleapis.com')) {
            return new Response('429', { status: 429 });
          }
          if (url.includes('openrouter.ai')) {
            capturedOrBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            return new Response(
              JSON.stringify({ choices: [{ message: { content: 'Ringkasan PDF via OpenRouter OK' } }] }),
              { status: 200 },
            );
          }
          return new Response('err', { status: 500 });
        },
      },
    );

    const res = await svc.analyzeDocument(compressedPdf, {
      fileName: 'scan.pdf',
      mimeType: 'application/pdf',
      question: 'Ringkas PDF ini',
    });

    assert.equal(res.provider, 'openrouter');
    assert.equal(res.text, 'Ringkasan PDF via OpenRouter OK');
    assert.deepEqual(capturedOrBody.plugins, [{ id: 'file-parser', pdf: { engine: 'cloudflare-ai' } }]);
  });
});
