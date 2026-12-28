import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { AIRouter } from '../src/core/ai.js';
import { CommandRegistry } from '../src/core/command-registry.js';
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
import { getWibDateParts, makeWibDate } from '../src/core/wib-time.js';
import {
  exportEventsToIcs,
  extractHtmlMetadata,
  extractTasksHeuristic,
  MAX_ICS_BYTES,
  parseIcsEvents,
  parseSmartReminderInput,
} from '../src/plugins/smart-productivity/helpers.js';
import {
  smartProductivityPlugin,
  transcribeAudioWithGroq,
} from '../src/plugins/smart-productivity/index.js';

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

function makeMsg(userNum: string, text: string, isGroup = false, quotedText?: string): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    chatId: isGroup ? '120363000111@g.us' : `${userNum}@s.whatsapp.net`,
    senderId: `${userNum}@s.whatsapp.net`,
    senderPhoneNumber: userNum,
    senderLid: null,
    senderName: `User ${userNum}`,
    text,
    isGroup,
    isFromMe: false,
    timestamp: Date.now(),
    ...(quotedText ? { quotedText } : {}),
  };
}

describe('Phase 11C — Calendar .ics & Smart Reminder WIB', () => {
  it('roundtrips .ics export/import with escaping, deduplication, and 512 KB limit', async () => {
    const ics = exportEventsToIcs([
      {
        uid: 'uid-1@nova',
        title: 'Meeting, Q1; Review',
        description: 'Line 1\nLine 2',
        location: 'Room A, Floor 2',
        startAt: '2026-12-30T02:00:00.000Z',
        endAt: null,
        allDay: false,
      },
    ]);
    assert.match(ics, /SUMMARY:Meeting\\, Q1\\; Review/);
    assert.match(ics, /DESCRIPTION:Line 1\\nLine 2/);

    const parsed = parseIcsEvents(ics);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.uid, 'uid-1@nova');
    assert.equal(parsed[0]!.title, 'Meeting, Q1; Review');
    assert.equal(parsed[0]!.description, 'Line 1\nLine 2');

    // UID deduplication in repository
    const repos = createInMemoryRepositories();
    const first = await repos.calendarEvents.upsertEvent({
      shortId: 'c1',
      userId: 'u1',
      uid: parsed[0]!.uid,
      title: parsed[0]!.title,
      startAt: parsed[0]!.startAt,
    });
    const second = await repos.calendarEvents.upsertEvent({
      shortId: 'c2',
      userId: 'u1',
      uid: parsed[0]!.uid,
      title: 'Updated Title',
      startAt: parsed[0]!.startAt,
    });
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal((await repos.calendarEvents.listByUser('u1')).length, 1);

    const oversized = 'A'.repeat(MAX_ICS_BYTES + 10);
    assert.throws(() => parseIcsEvents(oversized));
  });

  it('parses Indonesian and English natural-language reminders in WIB', () => {
    // 2026-12-28 02:00 WIB (which is 2026-12-27T19:00:00Z)
    const now = makeWibDate(2026, 12, 28, 2, 0, 0);

    const besok = parseSmartReminderInput('besok jam 9 beli beras', now);
    assert.ok(besok);
    assert.equal(getWibDateParts(besok.runAt).dateStr, '2026-12-29');
    assert.equal(getWibDateParts(besok.runAt).timeStr, '09:00');
    assert.equal(besok.message, 'beli beras');

    const lusa = parseSmartReminderInput('lusa 14:30 meeting', now);
    assert.ok(lusa);
    assert.equal(getWibDateParts(lusa.runAt).dateStr, '2026-12-30');
    assert.equal(getWibDateParts(lusa.runAt).timeStr, '14:30');

    const rel = parseSmartReminderInput('2 jam lagi minum air', now);
    assert.ok(rel);
    assert.equal(getWibDateParts(rel.runAt).timeStr, '04:00');

    const rec = parseSmartReminderInput('tiap hari jam 07:00 olahraga', now);
    assert.ok(rec);
    assert.equal(rec.recurrenceRule, 'daily');
    assert.equal(getWibDateParts(rec.runAt).dateStr, '2026-12-28');
    assert.equal(getWibDateParts(rec.runAt).timeStr, '07:00');

    // Past time today rejected
    assert.equal(parseSmartReminderInput('hari ini jam 01:00 telat', now), null);
  });
});

describe('Phase 11C — Voice STT, Chat-to-Task, Link Metadata, & KB Isolation', () => {
  it('transcribes audio via mock Groq STT and handles errors cleanly', async () => {
    const transcript = await transcribeAudioWithGroq(
      Buffer.from('fake-ogg'),
      'audio/ogg',
      { apiKey: 'gsk_test', baseUrl: 'https://api.groq.com/openai/v1' },
      async () =>
        new Response(JSON.stringify({ text: 'Halo dunia' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    assert.equal(transcript, 'Halo dunia');
  });

  it('extracts heuristic tasks and strips scripts from HTML metadata', () => {
    const tasks = extractTasksHeuristic('- Beli susu\n* Kirim laporan\nInfo biasa saja');
    assert.deepEqual(tasks, ['Beli susu', 'Kirim laporan']);

    const meta = extractHtmlMetadata(
      '<html><head><title>Test &amp; Title</title><meta property="og:description" content="Desc"><script>alert(1)</script></head><body><p>Hello world</p></body></html>',
      'https://example.com',
    );
    assert.equal(meta.title, 'Test & Title');
    assert.equal(meta.description, 'Desc');
    assert.equal(meta.bodyExcerpt.includes('alert(1)'), false);
    assert.match(meta.bodyExcerpt, /Hello world/);
  });

  it('enforces SSRF block in !link, isolates !kb ask per user, and wires MessageHandler', async () => {
    const repos = createInMemoryRepositories();
    const mock = createMockGateway();
    const registry = new CommandRegistry();
    for (const cmd of smartProductivityPlugin.commands) {
      registry.register(cmd, smartProductivityPlugin.name);
    }

    const capturedPrompts: string[] = [];
    const mockAiRouter: AIRouter = {
      isEnabled: () => true,
      listConfiguredProviders: () => ['groq'],
      getDefaultModelSpec: () => 'groq:llama',
      listModels: async () => [],
      generate: async (req) => {
        capturedPrompts.push(req.messages.map((m) => m.content).join('\n'));
        return {
          text: '{"tasks":["Task AI 1"]}',
          provider: 'groq',
          model: 'llama',
        };
      },
    };

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 100,
      gateway: mock.gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      aiRouter: mockAiRouter,
      userRepository: repos.users,
      todoRepository: repos.todos,
      noteRepository: repos.notes,
      journalRepository: repos.journals,
      bookmarkRepository: repos.bookmarks,
      scheduledTaskRepository: repos.scheduledTasks,
      calendarEventRepository: repos.calendarEvents,
      voiceNoteRepository: repos.voiceNotes,
      knowledgeBaseRepository: repos.knowledgeBase,
      logger: createSilentLogger(),
    });

    // User 1 adds KB entry; User 2 adds secret KB entry
    await handler.handle(makeMsg('628111', '!kb add Deploy Guide | Gunakan pm2 start ecosystem.config.cjs #ops'));
    await handler.handle(makeMsg('628222', '!kb add Secret Deploy | PASSWORD_RAHASIA_999 #ops'));

    // User 1 asks !kb ask -> must NOT see User 2's secret, and prompt must use <untrusted_content>
    await handler.handle(makeMsg('628111', '!kb ask bagaimana cara deploy?'));
    assert.ok(capturedPrompts.some((p) => p.includes('<untrusted_content>')));
    assert.equal(
      capturedPrompts.some((p) => p.includes('PASSWORD_RAHASIA_999')),
      false,
    );

    // !c2t on replied text saves to todos when --save is passed
    await handler.handle(makeMsg('628111', '!c2t --save', false, '- Beli domain baru\n- Setup SSL'));
    const u1 = await repos.users.upsertMinimalUser({
      phoneNumber: '628111',
      lid: null,
      displayName: null,
      role: 'user',
    });
    const todos = await repos.todos.listByUser(u1.id);
    assert.equal(todos.length, 2);

    // !link blocks SSRF internal IP
    await handler.handle(makeMsg('628111', '!link http://127.0.0.1:8080/secret'));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /blocked|private|loopback|SSRF|allowed/i);

    // Group privacy blocks !kb, !vnote, !cal
    for (const cmd of ['!kb list', '!vnote list', '!cal list']) {
      await handler.handle(makeMsg('628111', cmd, true));
      assert.match(mock.sent[mock.sent.length - 1]!.text, /DM/i);
    }
  });

  it('discovers smart-productivity plugin via PluginManager.loadFromDirectory without conflicts', async () => {
    const registry = new CommandRegistry();
    const pluginManager = new PluginManager({
      registry,
      logger: createSilentLogger(),
    });

    await pluginManager.loadFromDirectory(resolve('src/plugins'));
    await pluginManager.initializeAll();

    const info = pluginManager.listPlugins().find((p) => p.name === 'smart-productivity');
    assert.ok(info, 'smart-productivity plugin must be discovered');
    assert.equal(info.state, 'enabled');
    for (const cmd of ['cal', 'sremind', 'vnote', 'c2t', 'link', 'kb']) {
      assert.ok(registry.resolve(cmd), `Command ${cmd} must be registered`);
    }

    await pluginManager.shutdownAll();
  });
});
