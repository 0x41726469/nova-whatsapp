import { randomUUID } from 'node:crypto';
import type {
  AfkStatusRepository,
  AutoReplyRuleRecord,
  AutoReplyRuleRepository,
  KeywordTriggerRecord,
  KeywordTriggerRepository,
  RuleMatchMode,
  TriggerActionType,
  TriggerMatchMode,
  UserAfkRecord,
} from './repositories.js';

export class InMemoryAutoReplyRuleRepository implements AutoReplyRuleRepository {
  private readonly rules = new Map<string, AutoReplyRuleRecord>();

  async createRule(input: {
    shortId: string;
    scopeChatId: string;
    ownerUserId: string;
    name: string;
    matchMode: RuleMatchMode;
    triggerText?: string | null;
    responseText: string;
    cooldownSec?: number;
    activeHoursWib?: string | null;
  }): Promise<AutoReplyRuleRecord> {
    const now = new Date().toISOString();
    const record: AutoReplyRuleRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      scopeChatId: input.scopeChatId,
      ownerUserId: input.ownerUserId,
      name: input.name,
      matchMode: input.matchMode,
      triggerText: input.triggerText ?? null,
      responseText: input.responseText,
      cooldownSec: input.cooldownSec ?? 60,
      activeHoursWib: input.activeHoursWib ?? null,
      isEnabled: true,
      lastTriggeredAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.rules.set(record.id, record);
    return { ...record };
  }

  async listByScope(scopeChatId: string): Promise<AutoReplyRuleRecord[]> {
    return Array.from(this.rules.values())
      .filter((r) => r.scopeChatId === scopeChatId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => ({ ...r }));
  }

  async listActiveForChat(chatId: string): Promise<AutoReplyRuleRecord[]> {
    return Array.from(this.rules.values())
      .filter(
        (r) =>
          r.isEnabled && (r.scopeChatId === chatId || r.scopeChatId === '__global__'),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => ({ ...r }));
  }

  async setEnabled(scopeChatId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const r of this.rules.values()) {
      if (r.scopeChatId === scopeChatId && r.shortId.toLowerCase() === needle) {
        r.isEnabled = isEnabled;
        r.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  async deleteRule(scopeChatId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, r] of this.rules.entries()) {
      if (r.scopeChatId === scopeChatId && r.shortId.toLowerCase() === needle) {
        this.rules.delete(id);
        return true;
      }
    }
    return false;
  }

  async touchTriggered(id: string, atIso: string): Promise<void> {
    const r = this.rules.get(id);
    if (r) {
      r.lastTriggeredAt = atIso;
    }
  }
}

export class InMemoryKeywordTriggerRepository implements KeywordTriggerRepository {
  private readonly triggers = new Map<string, KeywordTriggerRecord>();

  async createTrigger(input: {
    shortId: string;
    chatId: string;
    createdBy: string;
    keyword: string;
    matchMode: TriggerMatchMode;
    actionType: TriggerActionType;
    actionValue: string;
    cooldownSec?: number;
  }): Promise<KeywordTriggerRecord> {
    const now = new Date().toISOString();
    const record: KeywordTriggerRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      chatId: input.chatId,
      createdBy: input.createdBy,
      keyword: input.keyword,
      matchMode: input.matchMode,
      actionType: input.actionType,
      actionValue: input.actionValue,
      cooldownSec: input.cooldownSec ?? 30,
      isEnabled: true,
      triggerCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.triggers.set(record.id, record);
    return { ...record };
  }

  async listByChat(chatId: string): Promise<KeywordTriggerRecord[]> {
    return Array.from(this.triggers.values())
      .filter((t) => t.chatId === chatId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((t) => ({ ...t }));
  }

  async listActiveByChat(chatId: string): Promise<KeywordTriggerRecord[]> {
    return Array.from(this.triggers.values())
      .filter((t) => t.isEnabled && t.chatId === chatId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((t) => ({ ...t }));
  }

  async setEnabled(chatId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const t of this.triggers.values()) {
      if (t.chatId === chatId && t.shortId.toLowerCase() === needle) {
        t.isEnabled = isEnabled;
        t.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  async deleteTrigger(chatId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, t] of this.triggers.entries()) {
      if (t.chatId === chatId && t.shortId.toLowerCase() === needle) {
        this.triggers.delete(id);
        return true;
      }
    }
    return false;
  }

  async incrementTriggerCount(id: string): Promise<void> {
    const t = this.triggers.get(id);
    if (t) {
      t.triggerCount += 1;
    }
  }
}

export class InMemoryAfkStatusRepository implements AfkStatusRepository {
  private readonly statuses = new Map<string, UserAfkRecord>();

  async getByUser(userId: string): Promise<UserAfkRecord | null> {
    const s = this.statuses.get(userId);
    return s ? { ...s } : null;
  }

  async setAfk(
    userId: string,
    isAfk: boolean,
    reason?: string | null,
  ): Promise<UserAfkRecord> {
    const record: UserAfkRecord = {
      userId,
      isAfk,
      reason: isAfk ? (reason ?? null) : null,
      sinceAt: isAfk ? new Date().toISOString() : null,
    };
    this.statuses.set(userId, record);
    return { ...record };
  }
}
