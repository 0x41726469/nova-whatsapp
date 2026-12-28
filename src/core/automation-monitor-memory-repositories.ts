import { randomUUID } from 'node:crypto';
import type {
  PriceMonitorRecord,
  PriceMonitorRepository,
  RssSubscriptionRecord,
  RssSubscriptionRepository,
  WebChangeMonitorRecord,
  WebChangeMonitorRepository,
} from './repositories.js';

function isDueByInterval(
  isEnabled: boolean,
  lastCheckedAt: string | null,
  intervalMinutes: number,
  failCount: number,
  nowMs: number,
): boolean {
  if (!isEnabled) return false;
  if (!lastCheckedAt) return true;
  // Exponential backoff on consecutive failures (up to 4x interval)
  const backoffMultiplier = failCount >= 3 ? Math.min(4, failCount - 1) : 1;
  const dueAt = new Date(lastCheckedAt).getTime() + intervalMinutes * 60_000 * backoffMultiplier;
  return nowMs >= dueAt;
}

export class InMemoryRssSubscriptionRepository implements RssSubscriptionRepository {
  private readonly items = new Map<string, RssSubscriptionRecord>();

  async createSubscription(input: {
    shortId: string;
    userId: string;
    chatId: string;
    title: string;
    feedUrl: string;
    intervalMinutes: number;
    seenGuids?: string[];
  }): Promise<RssSubscriptionRecord> {
    const now = new Date().toISOString();
    const record: RssSubscriptionRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      chatId: input.chatId,
      title: input.title,
      feedUrl: input.feedUrl,
      intervalMinutes: input.intervalMinutes,
      seenGuids: (input.seenGuids ?? []).slice(0, 50),
      failCount: 0,
      lastError: null,
      lastCheckedAt: now,
      isEnabled: true,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record, seenGuids: [...record.seenGuids] };
  }

  async listByUser(userId: string): Promise<RssSubscriptionRecord[]> {
    return Array.from(this.items.values())
      .filter((r) => r.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => ({ ...r, seenGuids: [...r.seenGuids] }));
  }

  async getByUser(userId: string, shortId: string): Promise<RssSubscriptionRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const r of this.items.values()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        return { ...r, seenGuids: [...r.seenGuids] };
      }
    }
    return null;
  }

  async listDue(nowIso: string, limit = 10): Promise<RssSubscriptionRecord[]> {
    const nowMs = new Date(nowIso).getTime();
    return Array.from(this.items.values())
      .filter((r) => isDueByInterval(r.isEnabled, r.lastCheckedAt, r.intervalMinutes, r.failCount, nowMs))
      .slice(0, limit)
      .map((r) => ({ ...r, seenGuids: [...r.seenGuids] }));
  }

  async setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const r of this.items.values()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        r.isEnabled = isEnabled;
        if (isEnabled) r.failCount = 0;
        r.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, r] of this.items.entries()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }

  async recordCheckSuccess(
    id: string,
    seenGuids: string[],
    checkedAtIso: string,
    title?: string,
  ): Promise<void> {
    const r = this.items.get(id);
    if (r) {
      r.seenGuids = seenGuids.slice(0, 50);
      r.failCount = 0;
      r.lastError = null;
      r.lastCheckedAt = checkedAtIso;
      if (title) r.title = title;
      r.updatedAt = checkedAtIso;
    }
  }

  async recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void> {
    const r = this.items.get(id);
    if (r) {
      r.failCount += 1;
      r.lastError = errorMsg.slice(0, 300);
      r.lastCheckedAt = checkedAtIso;
      r.updatedAt = checkedAtIso;
    }
  }
}

export class InMemoryWebChangeMonitorRepository implements WebChangeMonitorRepository {
  private readonly items = new Map<string, WebChangeMonitorRecord>();

  async createMonitor(input: {
    shortId: string;
    userId: string;
    chatId: string;
    label: string;
    url: string;
    intervalMinutes: number;
    lastHash: string | null;
    lastSnippet: string | null;
  }): Promise<WebChangeMonitorRecord> {
    const now = new Date().toISOString();
    const record: WebChangeMonitorRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      chatId: input.chatId,
      label: input.label,
      url: input.url,
      intervalMinutes: input.intervalMinutes,
      lastHash: input.lastHash,
      lastSnippet: input.lastSnippet,
      failCount: 0,
      lastError: null,
      lastCheckedAt: now,
      isEnabled: true,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string): Promise<WebChangeMonitorRecord[]> {
    return Array.from(this.items.values())
      .filter((r) => r.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => ({ ...r }));
  }

  async getByUser(userId: string, shortId: string): Promise<WebChangeMonitorRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const r of this.items.values()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        return { ...r };
      }
    }
    return null;
  }

  async listDue(nowIso: string, limit = 10): Promise<WebChangeMonitorRecord[]> {
    const nowMs = new Date(nowIso).getTime();
    return Array.from(this.items.values())
      .filter((r) => isDueByInterval(r.isEnabled, r.lastCheckedAt, r.intervalMinutes, r.failCount, nowMs))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const r of this.items.values()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        r.isEnabled = isEnabled;
        if (isEnabled) r.failCount = 0;
        r.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, r] of this.items.entries()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }

  async recordCheckSuccess(
    id: string,
    lastHash: string,
    lastSnippet: string,
    checkedAtIso: string,
  ): Promise<void> {
    const r = this.items.get(id);
    if (r) {
      r.lastHash = lastHash;
      r.lastSnippet = lastSnippet;
      r.failCount = 0;
      r.lastError = null;
      r.lastCheckedAt = checkedAtIso;
      r.updatedAt = checkedAtIso;
    }
  }

  async recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void> {
    const r = this.items.get(id);
    if (r) {
      r.failCount += 1;
      r.lastError = errorMsg.slice(0, 300);
      r.lastCheckedAt = checkedAtIso;
      r.updatedAt = checkedAtIso;
    }
  }
}

export class InMemoryPriceMonitorRepository implements PriceMonitorRepository {
  private readonly items = new Map<string, PriceMonitorRecord>();

  async createMonitor(input: {
    shortId: string;
    userId: string;
    chatId: string;
    label: string;
    url: string;
    currency: string;
    targetPrice: number | null;
    lastPrice: number | null;
    intervalMinutes: number;
  }): Promise<PriceMonitorRecord> {
    const now = new Date().toISOString();
    const record: PriceMonitorRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      chatId: input.chatId,
      label: input.label,
      url: input.url,
      currency: input.currency,
      targetPrice: input.targetPrice,
      lastPrice: input.lastPrice,
      intervalMinutes: input.intervalMinutes,
      failCount: 0,
      lastError: null,
      lastCheckedAt: now,
      isEnabled: true,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string): Promise<PriceMonitorRecord[]> {
    return Array.from(this.items.values())
      .filter((r) => r.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => ({ ...r }));
  }

  async getByUser(userId: string, shortId: string): Promise<PriceMonitorRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const r of this.items.values()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        return { ...r };
      }
    }
    return null;
  }

  async listDue(nowIso: string, limit = 10): Promise<PriceMonitorRecord[]> {
    const nowMs = new Date(nowIso).getTime();
    return Array.from(this.items.values())
      .filter((r) => isDueByInterval(r.isEnabled, r.lastCheckedAt, r.intervalMinutes, r.failCount, nowMs))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const r of this.items.values()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        r.isEnabled = isEnabled;
        if (isEnabled) r.failCount = 0;
        r.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, r] of this.items.entries()) {
      if (r.userId === userId && r.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }

  async recordCheckSuccess(
    id: string,
    lastPrice: number | null,
    currency: string,
    checkedAtIso: string,
  ): Promise<void> {
    const r = this.items.get(id);
    if (r) {
      r.lastPrice = lastPrice;
      r.currency = currency;
      r.failCount = 0;
      r.lastError = null;
      r.lastCheckedAt = checkedAtIso;
      r.updatedAt = checkedAtIso;
    }
  }

  async recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void> {
    const r = this.items.get(id);
    if (r) {
      r.failCount += 1;
      r.lastError = errorMsg.slice(0, 300);
      r.lastCheckedAt = checkedAtIso;
      r.updatedAt = checkedAtIso;
    }
  }
}
