import { createHash } from 'node:crypto';
import { redactSecrets } from '../utils/log-buffer.js';
import { normalizeLid, normalizePhoneNumber } from './owner-auth.js';
import type { CommandLogger, MessagingGateway } from './types.js';

export interface ErrorNotifierOptions {
  enabled: boolean;
  ownerNumbers: readonly string[];
  ownerLids: readonly string[];
  gateway: MessagingGateway;
  logger: CommandLogger;
  cooldownMs?: number;
  maxPerHour?: number;
  now?: () => number;
}

interface PendingAlert {
  scope: string;
  signature: string;
  message: string;
  timestampIso: string;
}

function formatWibTime(nowMs: number): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(nowMs));
}

export class ErrorNotifier {
  private readonly enabled: boolean;
  private readonly targetJid: string | null;
  private readonly gateway: MessagingGateway;
  private readonly logger: CommandLogger;
  private readonly cooldownMs: number;
  private readonly maxPerHour: number;
  private readonly now: () => number;

  private readonly lastSentBySignature = new Map<string, { sentAt: number; suppressed: number }>();
  private hourlyTimestamps: number[] = [];
  private pendingAlerts: PendingAlert[] = [];
  private isSending = false;

  constructor(options: ErrorNotifierOptions) {
    this.enabled = options.enabled;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.cooldownMs = options.cooldownMs ?? 300_000;
    this.maxPerHour = options.maxPerHour ?? 10;
    this.now = options.now ?? (() => Date.now());

    this.targetJid = this.resolveOwnerTargetJid(options.ownerNumbers, options.ownerLids);
  }

  private resolveOwnerTargetJid(
    ownerNumbers: readonly string[],
    ownerLids: readonly string[],
  ): string | null {
    for (const raw of ownerNumbers) {
      const pn = normalizePhoneNumber(raw);
      if (pn) return `${pn}@s.whatsapp.net`;
    }
    for (const raw of ownerLids) {
      const lid = normalizeLid(raw);
      if (lid) return `${lid}@lid`;
    }
    return null;
  }

  getTargetJid(): string | null {
    return this.targetJid;
  }

  async notify(scope: string, error: unknown, timeoutMs = 3000): Promise<boolean> {
    if (!this.enabled || !this.targetJid || this.isSending) {
      return false;
    }

    const rawText = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const scrubbed = redactSecrets(rawText).slice(0, 320);
    const signature = createHash('sha256')
      .update(`${scope}:${scrubbed}`)
      .digest('hex')
      .slice(0, 10);

    const currentMs = this.now();
    this.hourlyTimestamps = this.hourlyTimestamps.filter((ts) => currentMs - ts < 3_600_000);

    const prev = this.lastSentBySignature.get(signature);
    if (prev && currentMs - prev.sentAt < this.cooldownMs) {
      prev.suppressed += 1;
      return false;
    }

    if (this.hourlyTimestamps.length >= this.maxPerHour) {
      if (prev) {
        prev.suppressed += 1;
      } else {
        this.lastSentBySignature.set(signature, { sentAt: currentMs, suppressed: 1 });
      }
      return false;
    }

    if (this.gateway.getStatus().connection !== 'open') {
      if (this.pendingAlerts.length >= 5) {
        this.pendingAlerts.shift();
      }
      this.pendingAlerts.push({
        scope,
        signature,
        message: scrubbed,
        timestampIso: formatWibTime(currentMs),
      });
      return false;
    }

    const suppressedSinceLast = prev?.suppressed ?? 0;
    this.lastSentBySignature.set(signature, { sentAt: currentMs, suppressed: 0 });
    this.hourlyTimestamps.push(currentMs);

    const lines = [
      `🚨 *NOVA Error Alert*`,
      `- Scope: ${scope}`,
      `- Time (WIB): ${formatWibTime(currentMs)}`,
      `- Sig: \`${signature}\``,
      ...(suppressedSinceLast > 0 ? [`- Suppressed since last: ${suppressedSinceLast}x`] : []),
      `- Error: ${scrubbed}`,
    ];

    return this.safeSend(lines.join('\n'), timeoutMs);
  }

  async flushPending(timeoutMs = 3000): Promise<number> {
    if (
      !this.enabled ||
      !this.targetJid ||
      this.isSending ||
      this.pendingAlerts.length === 0 ||
      this.gateway.getStatus().connection !== 'open'
    ) {
      return 0;
    }

    const batch = this.pendingAlerts.splice(0, 5);
    const lines = [
      `🚨 *NOVA Buffered Error Alerts (${batch.length})*`,
      ...batch.map(
        (a, i) => `${i + 1}. [${a.timestampIso}] *${a.scope}* (\`${a.signature}\`): ${a.message}`,
      ),
    ];

    const sent = await this.safeSend(lines.join('\n'), timeoutMs);
    return sent ? batch.length : 0;
  }

  private async safeSend(text: string, timeoutMs: number): Promise<boolean> {
    if (!this.targetJid) return false;
    this.isSending = true;
    try {
      await Promise.race([
        this.gateway.sendText(this.targetJid, text),
        new Promise<never>((_resolve, reject) => {
          const t = setTimeout(() => reject(new Error('Error alert send timed out')), timeoutMs);
          t.unref?.();
        }),
      ]);
      return true;
    } catch (sendErr) {
      this.logger.warn({ err: sendErr }, 'Failed to deliver ErrorNotifier alert to owner');
      return false;
    } finally {
      this.isSending = false;
    }
  }
}
