import { BoundedCache } from '../utils/bounded-cache.js';
import type {
  AutoReplyRuleRepository,
  KeywordTriggerRepository,
  RuleMatchMode,
} from './repositories.js';
import type {
  CommandLogger,
  MessagingGateway,
  NormalizedMessage,
} from './types.js';
import { getWibDateParts } from './wib-time.js';

export function isValidWibHoursRange(rangeStr: string): boolean {
  const m = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(rangeStr.trim());
  return Boolean(m);
}

export function isWithinWibHours(rangeStr: string | null | undefined, now: Date = new Date()): boolean {
  if (!rangeStr || !rangeStr.trim()) {
    return true;
  }
  const m = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(rangeStr.trim());
  if (!m) {
    return true;
  }
  const startMin = Number(m[1]) * 60 + Number(m[2]);
  const endMin = Number(m[3]) * 60 + Number(m[4]);
  const wib = getWibDateParts(now);
  const nowMin = wib.hour * 60 + wib.minute;

  if (startMin === endMin) {
    return true;
  }
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight range, e.g. 22:00-07:00
  return nowMin >= startMin || nowMin < endMin;
}

function escapeRegexLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchesSafeRule(
  incomingText: string,
  mode: RuleMatchMode,
  pattern: string | null | undefined,
): boolean {
  if (mode === 'always') {
    return true;
  }
  const needle = (pattern ?? '').trim();
  if (!needle) {
    return false;
  }

  const textLower = incomingText.toLowerCase();
  const needleLower = needle.toLowerCase();

  switch (mode) {
    case 'exact':
      return textLower.trim() === needleLower;
    case 'contains':
      return textLower.includes(needleLower);
    case 'startswith':
      return textLower.trimStart().startsWith(needleLower);
    case 'word': {
      // Escaped literal with non-word boundaries -> O(n) safe, zero ReDoS
      const escaped = escapeRegexLiteral(needleLower);
      const regex = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, 'i');
      return regex.test(textLower);
    }
    default:
      return false;
  }
}

export function renderAutomationTemplate(
  template: string,
  params: { userName: string; groupName?: string; now?: Date },
): string {
  const wib = getWibDateParts(params.now ?? new Date());
  return template
    .replace(/\{user\}/gi, params.userName)
    .replace(/\{group\}/gi, params.groupName ?? 'chat ini')
    .replace(/\{time\}/gi, wib.timeStr)
    .replace(/\{date\}/gi, wib.dateStr);
}

export interface AutomationEngineOptions {
  autoReplyRules: AutoReplyRuleRepository;
  keywordTriggers: KeywordTriggerRepository;
  gateway: MessagingGateway;
  logger: CommandLogger;
  commandPrefix: string;
  maxTriggersPerHourPerChat?: number;
  nowFn?: () => number;
}

export class AutomationEngine {
  private readonly autoReplyRules: AutoReplyRuleRepository;
  private readonly keywordTriggers: KeywordTriggerRepository;
  private readonly gateway: MessagingGateway;
  private readonly logger: CommandLogger;
  private readonly commandPrefix: string;
  private readonly maxPerHourPerChat: number;
  private readonly nowFn: () => number;

  private readonly cooldownCache = new BoundedCache<string, number>(1000);
  private readonly hourlyChatHits = new BoundedCache<string, number[]>(200);

  constructor(options: AutomationEngineOptions) {
    this.autoReplyRules = options.autoReplyRules;
    this.keywordTriggers = options.keywordTriggers;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.commandPrefix = options.commandPrefix;
    this.maxPerHourPerChat = options.maxTriggersPerHourPerChat ?? 20;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private canFireInChat(chatId: string, nowMs: number): boolean {
    const prev = this.hourlyChatHits.get(chatId) ?? [];
    const recent = prev.filter((ts) => nowMs - ts < 3_600_000);
    if (recent.length >= this.maxPerHourPerChat) {
      this.hourlyChatHits.set(chatId, recent);
      return false;
    }
    return true;
  }

  private recordChatHit(chatId: string, nowMs: number): void {
    const prev = this.hourlyChatHits.get(chatId) ?? [];
    const recent = prev.filter((ts) => nowMs - ts < 3_600_000);
    recent.push(nowMs);
    this.hourlyChatHits.set(chatId, recent);
  }

  private isOnCooldown(key: string, cooldownSec: number, nowMs: number): boolean {
    const lastMs = this.cooldownCache.get(key);
    if (lastMs === undefined) {
      return false;
    }
    return nowMs - lastMs < cooldownSec * 1000;
  }

  async processNonCommand(
    message: NormalizedMessage,
    dispatchAliasCommand?: (commandText: string) => Promise<void>,
  ): Promise<boolean> {
    if (
      message.isFromMe ||
      message.chatId === 'status@broadcast' ||
      !message.text.trim() ||
      message.text.trimStart().startsWith(this.commandPrefix)
    ) {
      return false;
    }

    const nowMs = this.nowFn();
    const nowDate = new Date(nowMs);
    if (!this.canFireInChat(message.chatId, nowMs)) {
      return false;
    }

    const userName = message.senderName?.trim() || message.senderPhoneNumber || 'User';

    try {
      // 1. Evaluate Keyword Triggers for this chat (at most 1 match)
      const triggers = await this.keywordTriggers.listActiveByChat(message.chatId);
      for (const trg of triggers) {
        if (!matchesSafeRule(message.text, trg.matchMode, trg.keyword)) {
          continue;
        }
        const cdKey = `trg:${trg.id}:${message.chatId}:${message.senderId}`;
        if (this.isOnCooldown(cdKey, trg.cooldownSec, nowMs)) {
          continue;
        }

        if (trg.actionType === 'alias') {
          if (!trg.actionValue.startsWith(this.commandPrefix) || !dispatchAliasCommand) {
            continue;
          }
          this.cooldownCache.set(cdKey, nowMs);
          this.recordChatHit(message.chatId, nowMs);
          await this.keywordTriggers.incrementTriggerCount(trg.id).catch(() => {});
          await dispatchAliasCommand(trg.actionValue);
          return true;
        }

        if (trg.actionType === 'react' && this.gateway.sendReaction) {
          const targetKey = message.messageKey ?? {
            remoteJid: message.chatId,
            id: message.id,
            fromMe: message.isFromMe,
            ...(message.isGroup ? { participant: message.senderId } : {}),
          };
          this.cooldownCache.set(cdKey, nowMs);
          this.recordChatHit(message.chatId, nowMs);
          await this.gateway.sendReaction(message.chatId, targetKey, trg.actionValue);
          await this.keywordTriggers.incrementTriggerCount(trg.id).catch(() => {});
          return true;
        }

        if (trg.actionType === 'reply') {
          const rendered = renderAutomationTemplate(trg.actionValue, { userName, now: nowDate });
          this.cooldownCache.set(cdKey, nowMs);
          this.recordChatHit(message.chatId, nowMs);
          await this.gateway.sendText(message.chatId, rendered, message.id);
          await this.keywordTriggers.incrementTriggerCount(trg.id).catch(() => {});
          return true;
        }
      }

      // 2. Evaluate Auto Reply Rules for this chat / global (at most 1 match)
      const rules = await this.autoReplyRules.listActiveForChat(message.chatId);
      for (const rule of rules) {
        if (!isWithinWibHours(rule.activeHoursWib, nowDate)) {
          continue;
        }
        if (!matchesSafeRule(message.text, rule.matchMode, rule.triggerText)) {
          continue;
        }
        const cdKey = `ar:${rule.id}:${message.chatId}:${message.senderId}`;
        if (this.isOnCooldown(cdKey, rule.cooldownSec, nowMs)) {
          continue;
        }

        const rendered = renderAutomationTemplate(rule.responseText, { userName, now: nowDate });
        this.cooldownCache.set(cdKey, nowMs);
        this.recordChatHit(message.chatId, nowMs);
        await this.gateway.sendText(message.chatId, rendered, message.id);
        await this.autoReplyRules.touchTriggered(rule.id, nowDate.toISOString()).catch(() => {});
        return true;
      }
    } catch (error) {
      this.logger.warn(
        { err: error, chatId: message.chatId, messageId: message.id },
        'AutomationEngine evaluation failed (isolated)',
      );
    }

    return false;
  }
}
