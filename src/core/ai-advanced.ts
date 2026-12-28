import { redactSecrets } from '../utils/log-buffer.js';
import { AIError, type AIRouter } from './ai.js';
import {
  MAX_AI_INPUT_CHARS,
  trimInputText,
  UNTRUSTED_CONTENT_POLICY,
  validateModelAllowlist,
  wrapUntrustedContent,
} from './ai-session.js';
import type { CommandLogger } from './types.js';

export const CODE_SUBMODES = ['explain', 'review', 'debug', 'refactor', 'write'] as const;
export type CodeSubmode = (typeof CODE_SUBMODES)[number];

export const DEBATE_MAX_ROUNDS = 2;
export const DEBATE_GLOBAL_TIMEOUT_MS = 60_000;
export const PER_CALL_TIMEOUT_MS = 25_000;

function formatConciseAIError(error: unknown, targetLabel?: string): string {
  if (error instanceof AIError) {
    const prefix = targetLabel ? `${targetLabel}: ` : error.provider ? `${error.provider}: ` : '';
    if (error.statusCode) {
      return redactSecrets(`${prefix}HTTP ${error.statusCode} (${error.code})`).slice(0, 140);
    }
    return redactSecrets(`${prefix}${error.code}`).slice(0, 140);
  }
  const msg = error instanceof Error ? error.message : String(error);
  const httpMatch = /\bHTTP\s+(\d{3})\b/i.exec(msg) ?? /\((\d{3})\)/.exec(msg);
  if (httpMatch && targetLabel) {
    return `${targetLabel}: HTTP ${httpMatch[1]}`;
  }
  return redactSecrets(msg).slice(0, 140);
}

function resolveProviderTargetSpec(aiRouter: AIRouter, providerName: string): string | null {
  const fromHelper = aiRouter.getProviderDefaultModel?.(providerName);
  if (fromHelper && !fromHelper.endsWith(':')) {
    return `${providerName}:${fromHelper}`;
  }
  // Fallback for mock routers in tests that don't implement getProviderDefaultModel
  try {
    const resolved = aiRouter.resolveTarget(`${providerName}:`);
    if (
      resolved.provider === providerName &&
      resolved.model &&
      !resolved.model.endsWith(':')
    ) {
      return `${resolved.provider}:${resolved.model}`;
    }
  } catch {
    // Expected when provider has no model
  }
  return null;
}

export async function runCodingAssistant(
  aiRouter: AIRouter,
  options: {
    mode: CodeSubmode;
    input: string;
    logger?: CommandLogger;
  },
): Promise<{ text: string; provider: string; model: string }> {
  const { text: trimmed } = trimInputText(options.input, MAX_AI_INPUT_CHARS);
  const modeInstructions: Record<CodeSubmode, string> = {
    explain: 'Explain what the code inside <untrusted_content> does step-by-step clearly and concisely.',
    review: 'Perform a senior code review on the code inside <untrusted_content>: identify bugs, security risks, edge cases, and maintainability improvements.',
    debug: 'Analyze the code/error inside <untrusted_content>, identify the root cause, and propose a concrete fix.',
    refactor: 'Suggest a cleaner, safer, idiomatic refactoring of the code inside <untrusted_content>.',
    write: 'Write clean, well-typed, secure code fulfilling the requirement inside <untrusted_content>.',
  };

  try {
    const res = await aiRouter.generate({
      systemPrompt: [
        'You are an expert software engineer assistant.',
        `Task: ${modeInstructions[options.mode]}`,
        UNTRUSTED_CONTENT_POLICY,
      ].join('\n'),
      messages: [{ role: 'user', content: wrapUntrustedContent(trimmed) }],
      maxTokens: 1200,
      timeoutMs: PER_CALL_TIMEOUT_MS,
    });
    return { text: res.text.trim(), provider: res.provider, model: res.model };
  } catch (error) {
    const reason = formatConciseAIError(error);
    options.logger?.warn({ mode: options.mode, reason }, 'Coding assistant call failed');
    throw new Error(reason);
  }
}

export interface DebateTurn {
  round: number;
  agent: string;
  text: string;
  failed?: boolean;
}

export interface DebateResult {
  turns: DebateTurn[];
  synthesis: string;
  provider: string;
  model: string;
}

export async function runMultiAgentDiscussion(
  aiRouter: AIRouter,
  options: {
    topic: string;
    rounds: number;
    logger?: CommandLogger;
  },
): Promise<DebateResult> {
  const safeRounds = Math.max(1, Math.min(DEBATE_MAX_ROUNDS, Math.floor(options.rounds)));
  const { text: cleanTopic } = trimInputText(options.topic, 1500);
  const deadline = Date.now() + DEBATE_GLOBAL_TIMEOUT_MS;
  const agents = [
    {
      name: 'Pro (Optimis)',
      rolePrompt: 'Argue the strongest practical benefits, opportunities, and upside of the topic concisely (max 120 words).',
    },
    {
      name: 'Kontra (Kritis)',
      rolePrompt: 'Argue the key risks, edge cases, trade-offs, and failure modes of the topic concisely (max 120 words).',
    },
  ] as const;

  const turns: DebateTurn[] = [];

  for (let round = 1; round <= safeRounds; round++) {
    for (const agent of agents) {
      if (Date.now() > deadline) {
        turns.push({ round, agent: agent.name, text: '[Timeout global diskusi tercapai]', failed: true });
        break;
      }

      const priorContext =
        turns.length > 0
          ? turns.map((t) => `[R${t.round} ${t.agent}]: ${t.text}`).join('\n')
          : '(Belum ada argumen sebelumnya)';

      try {
        const res = await aiRouter.generate({
          systemPrompt: [
            `Kamu berperan sebagai panelis "${agent.name}".`,
            `Tugasmu: ${agent.rolePrompt}`,
            UNTRUSTED_CONTENT_POLICY,
          ].join('\n'),
          messages: [
            {
              role: 'user',
              content: `Topik:\n${wrapUntrustedContent(cleanTopic, 1500)}\n\nArgumen sebelumnya:\n${wrapUntrustedContent(priorContext, 2500)}`,
            },
          ],
          maxTokens: 320,
          timeoutMs: 20_000,
        });
        turns.push({ round, agent: agent.name, text: res.text.trim().slice(0, 800) });
      } catch (error) {
        const reason = formatConciseAIError(error);
        options.logger?.warn({ round, agent: agent.name, reason }, 'Debate agent turn failed');
        turns.push({ round, agent: agent.name, text: `[Gagal: ${reason}]`, failed: true });
      }
    }
  }

  const transcript = turns.map((t) => `[R${t.round} ${t.agent}]: ${t.text}`).join('\n');
  let synthesis = 'Sintesis moderator tidak tersedia karena timeout.';
  let modProvider = 'unknown';
  let modModel = 'unknown';

  if (Date.now() <= deadline) {
    try {
      const modRes = await aiRouter.generate({
        systemPrompt: [
          'Kamu adalah Moderator netral. Buat sintesis seimbang, poin kesepakatan, risiko utama, dan kesimpulan praktis dari topik dan transkrip diskusi berikut.',
          UNTRUSTED_CONTENT_POLICY,
        ].join('\n'),
        messages: [
          {
            role: 'user',
            content: `Topik:\n${wrapUntrustedContent(cleanTopic, 1500)}\n\nTranskrip Diskusi:\n${wrapUntrustedContent(transcript, 3500)}`,
          },
        ],
        maxTokens: 450,
        timeoutMs: 20_000,
      });
      synthesis = modRes.text.trim();
      modProvider = modRes.provider;
      modModel = modRes.model;
    } catch (error) {
      const reason = formatConciseAIError(error);
      options.logger?.warn({ reason }, 'Debate moderator synthesis failed');
      synthesis = `[Sintesis moderator gagal: ${reason}]`;
    }
  }

  return { turns, synthesis, provider: modProvider, model: modModel };
}

export interface ComparisonEntry {
  target: string;
  ok: boolean;
  latencyMs: number;
  text?: string;
  error?: string;
}

export interface ModelComparisonResult {
  insufficientModels: boolean;
  availableTargets: string[];
  entries: ComparisonEntry[];
}

export async function runModelComparison(
  aiRouter: AIRouter,
  options: {
    prompt: string;
    modelSpecs?: readonly string[];
    logger?: CommandLogger;
  },
): Promise<ModelComparisonResult> {
  const { text: cleanPrompt } = trimInputText(options.prompt, MAX_AI_INPUT_CHARS);
  const targets: string[] = [];
  const seen = new Set<string>();

  if (options.modelSpecs && options.modelSpecs.length > 0) {
    if (options.modelSpecs.length < 2 || options.modelSpecs.length > 3) {
      throw new Error('Perbandingan model membutuhkan 2 sampai 3 model (contoh: --models groq:...,openrouter:...).');
    }
    for (const rawSpec of options.modelSpecs) {
      const validated = validateModelAllowlist(rawSpec, aiRouter);
      if (!seen.has(validated.normalized)) {
        seen.add(validated.normalized);
        targets.push(validated.normalized);
      }
    }
  } else {
    const configuredProviders = aiRouter.listConfiguredProviders();
    for (const prov of configuredProviders) {
      if (targets.length >= 3) break;
      const spec = resolveProviderTargetSpec(aiRouter, prov);
      if (spec && !seen.has(spec)) {
        seen.add(spec);
        targets.push(spec);
      }
    }
  }

  if (targets.length < 2) {
    return {
      insufficientModels: true,
      availableTargets: targets,
      entries: [],
    };
  }

  const settled = await Promise.allSettled(
    targets.map(async (target): Promise<ComparisonEntry> => {
      const start = Date.now();
      try {
        const res = await aiRouter.generate({
          model: target,
          systemPrompt: [
            'Answer the user question/prompt inside <untrusted_content> clearly and concisely.',
            UNTRUSTED_CONTENT_POLICY,
          ].join('\n'),
          messages: [{ role: 'user', content: wrapUntrustedContent(cleanPrompt) }],
          maxTokens: 600,
          timeoutMs: PER_CALL_TIMEOUT_MS,
          noFallback: true,
        });
        return {
          target: `${res.provider}:${res.model}`,
          ok: true,
          latencyMs: Date.now() - start,
          text: res.text.trim().slice(0, 1200),
        };
      } catch (error) {
        const reason = formatConciseAIError(error, target);
        options.logger?.warn({ target, reason }, 'Model comparison candidate failed');
        return {
          target,
          ok: false,
          latencyMs: Date.now() - start,
          error: reason,
        };
      }
    }),
  );

  const entries: ComparisonEntry[] = settled.map((item, idx) =>
    item.status === 'fulfilled'
      ? item.value
      : {
          target: targets[idx] ?? 'unknown',
          ok: false,
          latencyMs: 0,
          error: formatConciseAIError(item.reason, targets[idx]),
        },
  );

  return {
    insufficientModels: false,
    availableTargets: targets,
    entries,
  };
}

export interface SecondOpinionResult {
  text: string;
  provider: string;
  model: string;
  sameModelFallback: boolean;
}

export async function runSecondOpinion(
  aiRouter: AIRouter,
  options: {
    content: string;
    question?: string;
    logger?: CommandLogger;
  },
): Promise<SecondOpinionResult> {
  const { text: cleanContent } = trimInputText(options.content, MAX_AI_INPUT_CHARS);
  const defaultTarget = aiRouter.getDefaultTarget();
  const configured = aiRouter.listConfiguredProviders();

  const alternateTargets: string[] = [];
  for (const prov of configured) {
    if (defaultTarget && prov === defaultTarget.provider) continue;
    const spec = resolveProviderTargetSpec(aiRouter, prov);
    if (spec) {
      alternateTargets.push(spec);
    }
  }

  const contextPart = options.question?.trim()
    ? `Konteks/Pertanyaan: ${options.question.trim().slice(0, 300)}\n\n`
    : '';

  const systemPrompt = [
    'You are a critical, objective Second-Opinion Reviewer.',
    'Tugasmu: berikan second opinion kritis terhadap materi/jawaban di dalam <untrusted_content> dengan 4 bagian ringkas:',
    '1. *Poin Kuat*',
    '2. *Potensi Salah / Asumsi Berisiko*',
    '3. *Hal yang Terlewat*',
    '4. *Rekomendasi Perbaikan*',
    UNTRUSTED_CONTENT_POLICY,
  ].join('\n');

  const requestMessages = [
    {
      role: 'user' as const,
      content: `${contextPart}${wrapUntrustedContent(cleanContent)}`,
    },
  ];

  const failures: string[] = [];

  for (const altTarget of alternateTargets) {
    try {
      const res = await aiRouter.generate({
        model: altTarget,
        systemPrompt,
        messages: requestMessages,
        maxTokens: 900,
        timeoutMs: PER_CALL_TIMEOUT_MS,
        noFallback: true,
      });
      return {
        text: res.text.trim(),
        provider: res.provider,
        model: res.model,
        sameModelFallback: Boolean(defaultTarget && res.provider === defaultTarget.provider),
      };
    } catch (error) {
      const reason = formatConciseAIError(error, altTarget);
      failures.push(reason);
      options.logger?.warn({ target: altTarget, reason }, 'Second opinion alternate candidate failed; trying next');
    }
  }

  // Fallback to default/active model with honest sameModelFallback label
  try {
    const res = await aiRouter.generate({
      systemPrompt,
      messages: requestMessages,
      maxTokens: 900,
      timeoutMs: PER_CALL_TIMEOUT_MS,
    });
    return {
      text: res.text.trim(),
      provider: res.provider,
      model: res.model,
      sameModelFallback: true,
    };
  } catch (error) {
    const reason = formatConciseAIError(error, defaultTarget ? `${defaultTarget.provider}:${defaultTarget.model}` : undefined);
    failures.push(reason);
    options.logger?.warn({ reason }, 'Second opinion all candidates failed');
    throw new Error(redactSecrets(failures.join(' | ')));
  }
}
