import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { AgentRunner } from '../src/core/agent-runner.js';
import type { AIRouter } from '../src/core/ai.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { ErrorNotifier } from '../src/core/error-notifier.js';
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
import {
  validateWorkflowSteps,
  WorkflowEngine,
} from '../src/core/workflow-engine.js';
import { permissionMiddleware } from '../src/middleware/builtin.js';
import { workflowsAgentPlugin } from '../src/plugins/workflows-agent/index.js';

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

function makeMsg(userNum: string, text: string, isGroup = false): NormalizedMessage {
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

describe('Phase 12C — Workflow Chains & Smart Automation', () => {
  it('validates step limits, forbids recursive/dangerous commands, and executes 3-step chain with {{prev}}', async () => {
    assert.throws(
      () =>
        validateWorkflowSteps(
          Array.from({ length: 6 }, () => ({ type: 'send_message' as const, text: 'hi' })),
          '!',
        ),
      /antara 1 sampai 5/i,
    );
    assert.throws(
      () => validateWorkflowSteps([{ type: 'run_command', command: '!workflow run abc' }], '!'),
      /dilarang/i,
    );
    assert.throws(
      () => validateWorkflowSteps([{ type: 'run_command', command: '!restart' }], '!'),
      /dilarang/i,
    );
    assert.throws(
      () => validateWorkflowSteps([{ type: 'run_command', command: '!email inbox' }], '!'),
      /dilarang/i,
    );

    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });

    registry.register({
      name: 'echo',
      description: 'Echo test',
      permission: 'public',
      execute: async (ctx) => {
        await ctx.reply(`ECHO:${ctx.command.rawArgs}`);
      },
    });
    registry.register({
      name: 'adminonly',
      description: 'Owner test',
      permission: 'owner',
      execute: async (ctx) => {
        await ctx.reply('ADMIN_OK');
      },
    });

    const mockAi: AIRouter = {
      listProviders: () => ['mock'],
      listConfiguredProviders: () => ['mock'],
      generate: async (req) => ({
        text: `SUMMARY(${req.messages[1]?.content.includes('ECHO:halo') ? 'OK' : 'NO'})`,
        provider: 'mock',
        model: 'mock:v1',
      }),
    };

    const engine = new WorkflowEngine({
      workflows: repos.workflows,
      gateway,
      logger: createSilentLogger(),
      todos: repos.todos,
      aiRouter: mockAi,
      ownerNumbers: ['628111'],
      commandPrefix: '!',
    });

    manager.register(workflowsAgentPlugin);
    await manager.initializeAll();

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
      todoRepository: repos.todos,
      workflowRepository: repos.workflows,
      workflowEngine: engine,
      aiRouter: mockAi,
    });

    // Create 3-step workflow: !echo {{input}} => ai: Ringkas => send: Hasil={{prev}}
    await handler.handle(
      makeMsg('628222', '!workflow add pipeline | !echo {{input}} => ai: Ringkas => send: Hasil={{prev}}'),
    );
    const addMsg = sent.at(-1)?.text ?? '';
    assert.match(addMsg, /Workflow \*pipeline\* dibuat/i);
    const wfId = /ID:\s*`?([a-z0-9]+)/i.exec(addMsg)?.[1];
    assert.ok(wfId);

    await handler.handle(makeMsg('628222', `!workflow run ${wfId} halo`));
    assert.ok(sent.some((m) => m.text === 'Hasil=SUMMARY(OK)'));
    assert.match(sent.at(-1)?.text ?? '', /selesai \(3 step\)/i);

    // Non-owner workflow calling !adminonly must NOT bypass ownerOnly middleware
    await handler.handle(makeMsg('628222', '!workflow add escalate | !adminonly'));
    const escId = /ID:\s*`?([a-z0-9]+)/i.exec(sent.at(-1)?.text ?? '')?.[1];
    assert.ok(escId);
    await handler.handle(makeMsg('628222', `!workflow run ${escId}`));
    assert.ok(!sent.some((m) => m.text.includes('ADMIN_OK')));
    assert.match(sent.at(-1)?.text ?? '', /Access denied/i);
  });

  it('triggers Smart Automation only when active and ignores paused rules', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    manager.register(workflowsAgentPlugin);
    await manager.initializeAll();

    const engine = new WorkflowEngine({
      workflows: repos.workflows,
      gateway,
      logger: createSilentLogger(),
      todos: repos.todos,
      commandPrefix: '!',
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
      todoRepository: repos.todos,
      workflowRepository: repos.workflows,
      workflowEngine: engine,
    });

    await handler.handle(
      makeMsg('628222', '!smartauto add price_below ssd1 | send | Beli sekarang: {{input}}'),
    );
    const id = /ID:\s*`?([a-z0-9]+)/i.exec(sent.at(-1)?.text ?? '')?.[1];
    assert.ok(id);

    // Paused by default -> does not fire
    assert.equal(await engine.dispatchSmartEvent('price_below', 'ssd1', 'Rp 900.000'), 0);

    // Enable -> fires
    await handler.handle(makeMsg('628222', `!smartauto on ${id}`));
    assert.equal(await engine.dispatchSmartEvent('price_below', 'ssd1', 'Rp 900.000'), 1);
    assert.ok(sent.some((m) => m.text === 'Beli sekarang: Rp 900.000'));
  });
});

describe('Phase 12C — Autonomous AI Agent, AI Workflow Builder & Redaction', () => {
  it('enforces ownerOnly on !agent, max_steps=5, read-only tool allowlist, and <untrusted_tool_output>', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    await manager.loadFromDirectory(resolve('src/plugins'));
    await manager.initializeAll();

    assert.ok(manager.listPlugins().find((p) => p.name === 'workflows-agent'));
    assert.ok(registry.resolve('workflow'));
    assert.ok(registry.resolve('smartauto'));
    assert.ok(registry.resolve('agent'));
    assert.ok(registry.resolve('wfbuild'));

    let sawUntrustedTag = false;
    let callCount = 0;
    const mockAi: AIRouter = {
      listProviders: () => ['mock'],
      listConfiguredProviders: () => ['mock'],
      generate: async (req) => {
        callCount++;
        const lastMsg = req.messages[req.messages.length - 1]?.content ?? '';
        if (lastMsg.includes('<untrusted_tool_output>')) {
          sawUntrustedTag = true;
        }
        if (callCount === 1) {
          // Try calling a forbidden tool (email_send)
          return {
            text: JSON.stringify({ thought: 'try forbidden', action: 'email_send', args: {} }),
            provider: 'mock',
            model: 'mock:v1',
          };
        }
        if (callCount <= 6) {
          return {
            text: JSON.stringify({ thought: 'check todos', action: 'todo_list', args: {} }),
            provider: 'mock',
            model: 'mock:v1',
          };
        }
        return {
          text: JSON.stringify({ thought: 'done', final_answer: 'Selesai' }),
          provider: 'mock',
          model: 'mock:v1',
        };
      },
    };

    const agentRunner = new AgentRunner({
      aiRouter: mockAi,
      agentRuns: repos.agentRuns,
      todos: repos.todos,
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
      agentRunRepository: repos.agentRuns,
      agentRunner,
    });

    // Non-owner blocked
    await handler.handle(makeMsg('628222', '!agent cek todo saya'));
    assert.match(sent.at(-1)?.text ?? '', /owner/i);

    // Owner runs agent -> hits forbidden tool rejection + max_steps=5 + <untrusted_tool_output>
    await handler.handle(makeMsg('628111', '!agent cek semua task'));
    assert.equal(sawUntrustedTag, true);
    assert.match(sent.at(-1)?.text ?? '', /max_steps, 5 step/i);
  });

  it('redacts secrets in agent trace, workflow logs, and ErrorNotifier (including email credentials)', async () => {
    process.env.EMAIL_SMTP_PASS = 'smtp_secret_999';
    process.env.RESEND_API_KEY = 're_live_secret_888';

    try {
      const repos = createInMemoryRepositories();
      const { gateway, sent } = createMockGateway();

      // ErrorNotifier redaction check
      const notifier = new ErrorNotifier({
        enabled: true,
        ownerNumbers: ['628111'],
        ownerLids: [],
        gateway,
        logger: createSilentLogger(),
      });
      await notifier.notify(
        'email-test',
        new Error('Auth failed pass=smtp_secret_999 key=re_live_secret_888'),
      );
      const alertText = sent.at(-1)?.text ?? '';
      assert.ok(!alertText.includes('smtp_secret_999'));
      assert.ok(!alertText.includes('re_live_secret_888'));
      assert.match(alertText, /\[REDACTED\]/);

      // AgentRunner trace redaction check
      const user = await repos.users.upsertMinimalUser({
        phoneNumber: '628111',
        lid: null,
        displayName: 'Owner',
      });
      assert.ok(user);

      const leakyAi: AIRouter = {
        listProviders: () => ['mock'],
        listConfiguredProviders: () => ['mock'],
        generate: async () => ({
          text: JSON.stringify({
            thought: 'Using smtp_secret_999',
            final_answer: 'Key is re_live_secret_888',
          }),
          provider: 'mock',
          model: 'mock:v1',
        }),
      };
      const runner = new AgentRunner({ aiRouter: leakyAi, agentRuns: repos.agentRuns });
      const res = await runner.run({ userId: user.id, goal: 'test' });
      assert.ok(!res.finalAnswer.includes('re_live_secret_888'));
      const savedRuns = await repos.agentRuns.listByUser(user.id, 1);
      assert.ok(!JSON.stringify(savedRuns[0]).includes('smtp_secret_999'));
      assert.ok(!JSON.stringify(savedRuns[0]).includes('re_live_secret_888'));
    } finally {
      delete process.env.EMAIL_SMTP_PASS;
      delete process.env.RESEND_API_KEY;
    }
  });

  it('builds AI workflow draft in draft status (never auto-active) and rejects malicious drafts', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    manager.register(workflowsAgentPlugin);
    await manager.initializeAll();

    let returnEvil = false;
    const mockAi: AIRouter = {
      listProviders: () => ['mock'],
      listConfiguredProviders: () => ['mock'],
      generate: async () => ({
        text: returnEvil
          ? JSON.stringify({
              name: 'evil',
              steps: [{ type: 'run_command', command: '!restart --force' }],
            })
          : JSON.stringify({
              name: 'Cuaca Harian',
              steps: [
                { type: 'run_command', command: '!weather Jakarta' },
                { type: 'send_message', text: 'Info: {{prev}}' },
              ],
            }),
        provider: 'mock',
        model: 'mock:v1',
      }),
    };

    const engine = new WorkflowEngine({
      workflows: repos.workflows,
      gateway,
      logger: createSilentLogger(),
      aiRouter: mockAi,
      commandPrefix: '!',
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
      workflowRepository: repos.workflows,
      workflowEngine: engine,
      aiRouter: mockAi,
    });

    // Safe draft -> saved as DRAFT, cannot run until confirmed
    await handler.handle(makeMsg('628222', '!wfbuild cek cuaca jakarta lalu kirim'));
    const draftMsg = sent.at(-1)?.text ?? '';
    assert.match(draftMsg, /status: \*DRAFT\*/i);
    const id = /ID:\s*`?([a-z0-9]+)/i.exec(draftMsg)?.[1];
    assert.ok(id);

    await handler.handle(makeMsg('628222', `!workflow run ${id}`));
    assert.match(sent.at(-1)?.text ?? '', /masih berstatus \*draft\*/i);

    await handler.handle(makeMsg('628222', `!workflow confirm ${id}`));
    assert.match(sent.at(-1)?.text ?? '', /sekarang \*ACTIVE\*/i);

    // Malicious draft -> rejected
    returnEvil = true;
    await handler.handle(makeMsg('628222', '!wfbuild restart bot'));
    assert.match(sent.at(-1)?.text ?? '', /dilarang/i);
  });
});
