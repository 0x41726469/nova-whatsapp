import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BoundedCache } from '../utils/bounded-cache.js';
import { redactSecrets } from '../utils/log-buffer.js';
import type { AIRouter } from './ai.js';
import { parseCommand } from './command-parser.js';
import { normalizeLid, normalizePhoneNumber } from './owner-auth.js';
import type {
  AutomationWorkflowRecord,
  TodoRepository,
  WorkflowRepository,
  WorkflowStepDef,
  WorkflowTriggerType,
} from './repositories.js';
import type { CommandLogger, MessagingGateway } from './types.js';
import { UNTRUSTED_CONTENT_POLICY } from './ai-session.js';
import { getWibDateParts } from './wib-time.js';

export const MAX_WORKFLOW_STEPS = 5;
export const MAX_WORKFLOWS_PER_USER = 10;
export const WORKFLOW_TIMEOUT_MS = 30_000;
export const MAX_WORKFLOW_RUNS_PER_HOUR = 30;

export const FORBIDDEN_WORKFLOW_COMMANDS = new Set([
  'workflow',
  'wfbuild',
  'smartauto',
  'trigger',
  'autoreply',
  'agent',
  'restart',
  'eval',
  'exec',
  'shell',
  'backup',
  'email',
  'plugin',
]);

export const workflowDraftSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).optional(),
  steps: z
    .array(
      z.object({
        type: z.enum(['run_command', 'send_message', 'notify_owner', 'create_todo', 'summarize_ai']),
        command: z.string().trim().max(300).optional(),
        text: z.string().trim().max(1000).optional(),
        prompt: z.string().trim().max(500).optional(),
      }),
    )
    .min(1)
    .max(MAX_WORKFLOW_STEPS),
});

export function validateWorkflowSteps(
  steps: readonly WorkflowStepDef[],
  prefix = '!',
): WorkflowStepDef[] {
  if (steps.length < 1 || steps.length > MAX_WORKFLOW_STEPS) {
    throw new Error(`Workflow harus memiliki antara 1 sampai ${MAX_WORKFLOW_STEPS} step.`);
  }

  return steps.map((step, idx) => {
    const num = idx + 1;
    switch (step.type) {
      case 'run_command': {
        const cmdText = (step.command ?? '').trim();
        if (!cmdText) {
          throw new Error(`Step ${num}: command tidak boleh kosong.`);
        }
        const normalized = cmdText.startsWith(prefix) ? cmdText : `${prefix}${cmdText}`;
        const parsed = parseCommand(normalized, prefix);
        if (!parsed) {
          throw new Error(`Step ${num}: format command "${cmdText}" tidak valid.`);
        }
        if (FORBIDDEN_WORKFLOW_COMMANDS.has(parsed.name.toLowerCase())) {
          throw new Error(
            `Step ${num}: command "${prefix}${parsed.name}" dilarang di dalam workflow demi keamanan/anti-loop.`,
          );
        }
        return { type: 'run_command', command: normalized };
      }
      case 'send_message':
      case 'notify_owner':
      case 'create_todo': {
        const text = (step.text ?? '').trim();
        if (!text) {
          throw new Error(`Step ${num} (${step.type}): teks tidak boleh kosong.`);
        }
        return { type: step.type, text: text.slice(0, 1000) };
      }
      case 'summarize_ai': {
        const prompt = (step.prompt ?? step.text ?? 'Ringkas informasi berikut secara singkat.').trim();
        return { type: 'summarize_ai', prompt: prompt.slice(0, 500) };
      }
      default:
        throw new Error(`Step ${num}: tipe aksi tidak dikenali.`);
    }
  });
}

export function renderWorkflowTemplate(
  template: string,
  vars: {
    prev: string;
    input: string;
    user: string;
    now?: Date;
  },
): string {
  const wib = getWibDateParts(vars.now ?? new Date());
  return template
    .replace(/\{\{\s*prev\s*\}\}/gi, vars.prev)
    .replace(/\{\{\s*input\s*\}\}/gi, vars.input)
    .replace(/\{\{\s*user\s*\}\}/gi, vars.user)
    .replace(/\{\{\s*date\s*\}\}/gi, wib.dateStr)
    .replace(/\{\{\s*time\s*\}\}/gi, wib.timeStr);
}

export interface WorkflowEngineOptions {
  workflows: WorkflowRepository;
  gateway: MessagingGateway;
  logger: CommandLogger;
  todos?: TodoRepository;
  aiRouter?: AIRouter;
  ownerNumbers?: readonly string[];
  ownerLids?: readonly string[];
  commandPrefix?: string;
}

export interface WorkflowRunContext {
  userName: string;
  chatId: string;
  input: string;
  isOwner: boolean;
  executeCommand?: (commandText: string, chatId: string) => Promise<string>;
}

export class WorkflowEngine {
  private readonly workflows: WorkflowRepository;
  private readonly gateway: MessagingGateway;
  private readonly logger: CommandLogger;
  private readonly todos: TodoRepository | undefined;
  private readonly aiRouter: AIRouter | undefined;
  private readonly ownerTargetJid: string | null;
  private readonly commandPrefix: string;
  private readonly hourlyRuns = new BoundedCache<string, number[]>(200);

  constructor(options: WorkflowEngineOptions) {
    this.workflows = options.workflows;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.todos = options.todos;
    this.aiRouter = options.aiRouter;
    this.commandPrefix = options.commandPrefix ?? '!';
    this.ownerTargetJid = this.resolveOwnerJid(options.ownerNumbers ?? [], options.ownerLids ?? []);
  }

  private resolveOwnerJid(numbers: readonly string[], lids: readonly string[]): string | null {
    for (const raw of numbers) {
      const pn = normalizePhoneNumber(raw);
      if (pn) return `${pn}@s.whatsapp.net`;
    }
    for (const raw of lids) {
      const lid = normalizeLid(raw);
      if (lid) return `${lid}@lid`;
    }
    return null;
  }

  private checkRateLimit(userId: string): boolean {
    const now = Date.now();
    const recent = (this.hourlyRuns.get(userId) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= MAX_WORKFLOW_RUNS_PER_HOUR) {
      this.hourlyRuns.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.hourlyRuns.set(userId, recent);
    return true;
  }

  async executeWorkflow(
    workflow: AutomationWorkflowRecord,
    ctx: WorkflowRunContext,
  ): Promise<{ status: 'success' | 'failed' | 'aborted'; finalOutput: string; stepsCount: number }> {
    const startedAt = new Date().toISOString();
    const deadline = Date.now() + WORKFLOW_TIMEOUT_MS;
    const stepsLog: Array<Record<string, unknown>> = [];

    if (!this.checkRateLimit(workflow.userId)) {
      const errMsg = `Rate limit eksekusi workflow tercapai (maks ${MAX_WORKFLOW_RUNS_PER_HOUR}/jam).`;
      await this.workflows.recordRun({
        workflowId: workflow.id,
        userId: workflow.userId,
        status: 'aborted',
        stepsLog: [],
        errorMessage: redactSecrets(errMsg),
        startedAt,
        finishedAt: new Date().toISOString(),
      });
      return { status: 'aborted', finalOutput: errMsg, stepsCount: 0 };
    }

    let prev = ctx.input;
    try {
      const validated = validateWorkflowSteps(workflow.steps, this.commandPrefix);
      for (let i = 0; i < validated.length; i++) {
        if (Date.now() > deadline) {
          throw new Error('Workflow timeout (melebihi 30 detik).');
        }
        const step = validated[i]!;
        let stepOutput = '';

        if (step.type === 'run_command') {
          const cmdRendered = renderWorkflowTemplate(step.command ?? '', {
            prev,
            input: ctx.input,
            user: ctx.userName,
          });
          if (!ctx.executeCommand) {
            throw new Error('Command executor tidak tersedia untuk step run_command.');
          }
          stepOutput = await ctx.executeCommand(cmdRendered, ctx.chatId);
        } else if (step.type === 'send_message') {
          const msgRendered = renderWorkflowTemplate(step.text ?? '', {
            prev,
            input: ctx.input,
            user: ctx.userName,
          });
          await this.gateway.sendText(ctx.chatId, msgRendered);
          stepOutput = msgRendered;
        } else if (step.type === 'notify_owner') {
          const msgRendered = renderWorkflowTemplate(step.text ?? '', {
            prev,
            input: ctx.input,
            user: ctx.userName,
          });
          if (this.ownerTargetJid) {
            await this.gateway.sendText(
              this.ownerTargetJid,
              `*[Workflow: ${workflow.name}]*\n${msgRendered}`,
            );
          }
          stepOutput = msgRendered;
        } else if (step.type === 'create_todo') {
          const title = renderWorkflowTemplate(step.text ?? '', {
            prev,
            input: ctx.input,
            user: ctx.userName,
          }).slice(0, 200);
          if (this.todos) {
            await this.todos.createTodo({
              shortId: randomUUID().slice(0, 6),
              userId: workflow.userId,
              title,
              priority: 'medium',
            });
          }
          stepOutput = `To-Do dibuat: ${title}`;
        } else if (step.type === 'summarize_ai') {
          if (!this.aiRouter) {
            throw new Error('AI Router tidak aktif untuk step summarize_ai.');
          }
          const prompt = renderWorkflowTemplate(step.prompt ?? 'Ringkas teks berikut:', {
            prev,
            input: ctx.input,
            user: ctx.userName,
          });
          const aiRes = await this.aiRouter.generate({
            messages: [
              {
                role: 'system',
                content: [
                  'Kamu adalah asisten ringkas. Ringkas materi di dalam <untrusted_content> sesuai instruksi user.',
                  UNTRUSTED_CONTENT_POLICY,
                ].join('\n'),
              },
              {
                role: 'user',
                content: `${prompt}\n\n<untrusted_content>\n${prev.slice(0, 4000)}\n</untrusted_content>`,
              },
            ],
            maxTokens: 400,
          });
          stepOutput = aiRes.text.trim();
        }

        prev = stepOutput;
        stepsLog.push({
          step: i + 1,
          type: step.type,
          outputPreview: redactSecrets(stepOutput).slice(0, 240),
        });
      }

      await this.workflows.recordRun({
        workflowId: workflow.id,
        userId: workflow.userId,
        status: 'success',
        stepsLog,
        errorMessage: null,
        startedAt,
        finishedAt: new Date().toISOString(),
      });
      return { status: 'success', finalOutput: prev, stepsCount: validated.length };
    } catch (error) {
      const msg = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 400);
      await this.workflows
        .recordRun({
          workflowId: workflow.id,
          userId: workflow.userId,
          status: 'failed',
          stepsLog,
          errorMessage: msg,
          startedAt,
          finishedAt: new Date().toISOString(),
        })
        .catch(() => {});
      return { status: 'failed', finalOutput: msg, stepsCount: stepsLog.length };
    }
  }

  async dispatchSmartEvent(
    triggerType: Exclude<WorkflowTriggerType, 'manual'>,
    filterKey: string,
    eventSummary: string,
  ): Promise<number> {
    try {
      const rules = await this.workflows.listActiveByTrigger(triggerType);
      let triggered = 0;
      for (const rule of rules) {
        const expectedFilter =
          typeof rule.triggerConfig.filter === 'string' ? rule.triggerConfig.filter.trim().toLowerCase() : '';
        if (expectedFilter && !filterKey.toLowerCase().includes(expectedFilter)) {
          continue;
        }
        await this.executeWorkflow(rule, {
          userName: 'SmartAutomation',
          chatId: rule.chatId,
          input: eventSummary,
          isOwner: false,
        });
        triggered++;
      }
      return triggered;
    } catch (error) {
      this.logger.warn(
        { err: error, triggerType },
        'SmartAutomation event dispatch failed (isolated)',
      );
      return 0;
    }
  }

  async buildDraftFromNaturalLanguage(
    description: string,
    aiRouter: AIRouter,
  ): Promise<{ name: string; description?: string; steps: WorkflowStepDef[] }> {
    const res = await aiRouter.generate({
      messages: [
        {
          role: 'system',
          content: [
            'Ubah deskripsi user menjadi JSON workflow NOVA.',
            'Hanya kembalikan JSON valid tanpa markdown fence.',
            'Schema: {"name": string, "description"?: string, "steps": Array<{"type": "run_command"|"send_message"|"notify_owner"|"create_todo"|"summarize_ai", "command"?: string, "text"?: string, "prompt"?: string}>}',
            `Maksimal ${MAX_WORKFLOW_STEPS} step. Command harus aman (dilarang workflow, trigger, autoreply, agent, restart, eval, exec, backup, email, plugin).`,
          ].join('\n'),
        },
        {
          role: 'user',
          content: `<untrusted_content>\n${description.slice(0, 600)}\n</untrusted_content>`,
        },
      ],
      maxTokens: 600,
    });

    const raw = res.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
    const parsedJson: unknown = JSON.parse(raw);
    const validated = workflowDraftSchema.parse(parsedJson);
    const normalizedSteps: WorkflowStepDef[] = validated.steps.map((s) => ({
      type: s.type,
      ...(s.command !== undefined ? { command: s.command } : {}),
      ...(s.text !== undefined ? { text: s.text } : {}),
      ...(s.prompt !== undefined ? { prompt: s.prompt } : {}),
    }));
    const cleanSteps = validateWorkflowSteps(normalizedSteps, this.commandPrefix);
    return {
      name: validated.name,
      ...(validated.description ? { description: validated.description } : {}),
      steps: cleanSteps,
    };
  }
}
