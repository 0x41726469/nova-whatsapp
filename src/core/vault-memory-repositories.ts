import { randomUUID } from 'node:crypto';
import type {
  BudgetRecord,
  ClipboardRecord,
  ClipboardRepository,
  ExpenseRecord,
  ExpenseRepository,
  ExpenseTxType,
  FileVaultRepository,
  HabitLogRecord,
  HabitRecord,
  HabitRepository,
  JournalRecord,
  JournalRepository,
  UserFileRecord,
} from './repositories.js';

export class InMemoryHabitRepository implements HabitRepository {
  private readonly habits = new Map<string, HabitRecord>();
  private readonly logs = new Map<string, HabitLogRecord>();

  async createHabit(input: {
    shortId: string;
    userId: string;
    name: string;
    targetPerWeek?: number;
  }): Promise<HabitRecord> {
    const now = new Date().toISOString();
    const record: HabitRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      name: input.name,
      targetPerWeek: input.targetPerWeek ?? 7,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    this.habits.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string): Promise<HabitRecord[]> {
    return Array.from(this.habits.values())
      .filter((h) => h.userId === userId && h.isActive)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .map((h) => ({ ...h }));
  }

  async logDone(
    userId: string,
    shortId: string,
    logDate: string,
  ): Promise<{ habit: HabitRecord; alreadyLogged: boolean } | null> {
    const needle = shortId.trim().toLowerCase();
    const habit = Array.from(this.habits.values()).find(
      (h) => h.userId === userId && h.isActive && h.shortId.toLowerCase() === needle,
    );
    if (!habit) return null;

    const dup = Array.from(this.logs.values()).find(
      (l) => l.habitId === habit.id && l.logDate === logDate,
    );
    if (dup) {
      return { habit: { ...habit }, alreadyLogged: true };
    }

    const log: HabitLogRecord = {
      id: randomUUID(),
      habitId: habit.id,
      userId,
      logDate,
      createdAt: new Date().toISOString(),
    };
    this.logs.set(log.id, log);
    return { habit: { ...habit }, alreadyLogged: false };
  }

  async undoLog(userId: string, shortId: string, logDate: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    const habit = Array.from(this.habits.values()).find(
      (h) => h.userId === userId && h.shortId.toLowerCase() === needle,
    );
    if (!habit) return false;

    for (const [id, l] of this.logs.entries()) {
      if (l.habitId === habit.id && l.userId === userId && l.logDate === logDate) {
        this.logs.delete(id);
        return true;
      }
    }
    return false;
  }

  async listLogsByUser(userId: string, sinceDate?: string): Promise<HabitLogRecord[]> {
    return Array.from(this.logs.values())
      .filter((l) => l.userId === userId && (!sinceDate || l.logDate >= sinceDate))
      .sort((a, b) => b.logDate.localeCompare(a.logDate))
      .map((l) => ({ ...l }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, h] of this.habits.entries()) {
      if (h.userId === userId && h.shortId.toLowerCase() === needle) {
        this.habits.delete(id);
        for (const [logId, l] of this.logs.entries()) {
          if (l.habitId === id) this.logs.delete(logId);
        }
        return true;
      }
    }
    return false;
  }
}

export class InMemoryExpenseRepository implements ExpenseRepository {
  private readonly txs = new Map<string, ExpenseRecord>();
  private readonly budgets = new Map<string, BudgetRecord>();

  async addTransaction(input: {
    shortId: string;
    userId: string;
    type: ExpenseTxType;
    amountIdr: number;
    category: string;
    note?: string | null;
    txDate: string;
  }): Promise<ExpenseRecord> {
    const now = new Date().toISOString();
    const record: ExpenseRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      type: input.type,
      amountIdr: input.amountIdr,
      category: input.category,
      note: input.note ?? null,
      txDate: input.txDate,
      createdAt: now,
      updatedAt: now,
    };
    this.txs.set(record.id, record);
    return { ...record };
  }

  async listByUser(
    userId: string,
    filter?: { monthWib?: string; txDate?: string },
  ): Promise<ExpenseRecord[]> {
    return Array.from(this.txs.values())
      .filter((tx) => {
        if (tx.userId !== userId) return false;
        if (filter?.txDate && tx.txDate !== filter.txDate) return false;
        if (filter?.monthWib && !tx.txDate.startsWith(filter.monthWib)) return false;
        return true;
      })
      .sort((a, b) => {
        const d = b.txDate.localeCompare(a.txDate);
        return d !== 0 ? d : b.createdAt.localeCompare(a.createdAt);
      })
      .map((tx) => ({ ...tx }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, tx] of this.txs.entries()) {
      if (tx.userId === userId && tx.shortId.toLowerCase() === needle) {
        this.txs.delete(id);
        return true;
      }
    }
    return false;
  }

  async setBudget(
    userId: string,
    category: string,
    monthlyLimitIdr: number,
  ): Promise<BudgetRecord> {
    const key = `${userId}:${category}`;
    const now = new Date().toISOString();
    const prev = this.budgets.get(key);
    const record: BudgetRecord = {
      id: prev?.id ?? randomUUID(),
      userId,
      category,
      monthlyLimitIdr,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    };
    this.budgets.set(key, record);
    return { ...record };
  }

  async listBudgets(userId: string): Promise<BudgetRecord[]> {
    return Array.from(this.budgets.values())
      .filter((b) => b.userId === userId)
      .map((b) => ({ ...b }));
  }

  async deleteBudget(userId: string, category: string): Promise<boolean> {
    return this.budgets.delete(`${userId}:${category}`);
  }
}

export class InMemoryJournalRepository implements JournalRepository {
  private readonly entries = new Map<string, JournalRecord>();

  async createEntry(input: {
    shortId: string;
    userId: string;
    entryDate: string;
    mood?: string | null;
    content: string;
    tags?: string[];
  }): Promise<JournalRecord> {
    const now = new Date().toISOString();
    const record: JournalRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      entryDate: input.entryDate,
      mood: input.mood ?? null,
      content: input.content,
      tags: [...(input.tags ?? [])],
      createdAt: now,
      updatedAt: now,
    };
    this.entries.set(record.id, record);
    return { ...record, tags: [...record.tags] };
  }

  async listByUser(userId: string, monthWib?: string): Promise<JournalRecord[]> {
    return Array.from(this.entries.values())
      .filter((j) => j.userId === userId && (!monthWib || j.entryDate.startsWith(monthWib)))
      .sort((a, b) => {
        const d = b.entryDate.localeCompare(a.entryDate);
        return d !== 0 ? d : b.createdAt.localeCompare(a.createdAt);
      })
      .map((j) => ({ ...j, tags: [...j.tags] }));
  }

  async getByUser(userId: string, shortId: string): Promise<JournalRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const j of this.entries.values()) {
      if (j.userId === userId && j.shortId.toLowerCase() === needle) {
        return { ...j, tags: [...j.tags] };
      }
    }
    return null;
  }

  async searchByUser(userId: string, query: string): Promise<JournalRecord[]> {
    const q = query.trim().toLowerCase();
    return Array.from(this.entries.values())
      .filter(
        (j) =>
          j.userId === userId &&
          (j.content.toLowerCase().includes(q) ||
            (j.mood?.toLowerCase().includes(q) ?? false) ||
            j.tags.some((t) => t.toLowerCase().includes(q))),
      )
      .map((j) => ({ ...j, tags: [...j.tags] }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, j] of this.entries.entries()) {
      if (j.userId === userId && j.shortId.toLowerCase() === needle) {
        this.entries.delete(id);
        return true;
      }
    }
    return false;
  }
}

export class InMemoryClipboardRepository implements ClipboardRepository {
  private readonly clips = new Map<string, ClipboardRecord>();

  async saveClip(input: {
    shortId: string;
    userId: string;
    label?: string | null;
    content: string;
  }): Promise<ClipboardRecord> {
    const now = new Date().toISOString();
    const record: ClipboardRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      label: input.label ?? null,
      content: input.content,
      isPinned: false,
      expiresAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.clips.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string): Promise<ClipboardRecord[]> {
    return Array.from(this.clips.values())
      .filter((c) => c.userId === userId)
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return b.createdAt.localeCompare(a.createdAt);
      })
      .map((c) => ({ ...c }));
  }

  async getByUser(userId: string, shortId: string): Promise<ClipboardRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const c of this.clips.values()) {
      if (c.userId === userId && c.shortId.toLowerCase() === needle) {
        return { ...c };
      }
    }
    return null;
  }

  async togglePin(userId: string, shortId: string): Promise<ClipboardRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const c of this.clips.values()) {
      if (c.userId === userId && c.shortId.toLowerCase() === needle) {
        c.isPinned = !c.isPinned;
        c.updatedAt = new Date().toISOString();
        return { ...c };
      }
    }
    return null;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, c] of this.clips.entries()) {
      if (c.userId === userId && c.shortId.toLowerCase() === needle) {
        this.clips.delete(id);
        return true;
      }
    }
    return false;
  }

  async clearByUser(userId: string): Promise<number> {
    let removed = 0;
    for (const [id, c] of this.clips.entries()) {
      if (c.userId === userId && !c.isPinned) {
        this.clips.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}

export class InMemoryFileVaultRepository implements FileVaultRepository {
  private readonly files = new Map<string, UserFileRecord>();

  async createFile(input: {
    shortId: string;
    userId: string;
    displayName: string;
    storageName: string;
    mimeType: string;
    sizeBytes: number;
    tag?: string | null;
  }): Promise<UserFileRecord> {
    const now = new Date().toISOString();
    const record: UserFileRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      displayName: input.displayName,
      storageName: input.storageName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      tag: input.tag ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.files.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string, tag?: string): Promise<UserFileRecord[]> {
    const needle = tag?.trim().toLowerCase();
    return Array.from(this.files.values())
      .filter((f) => f.userId === userId && (!needle || f.tag?.toLowerCase() === needle))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((f) => ({ ...f }));
  }

  async getByUser(userId: string, shortId: string): Promise<UserFileRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const f of this.files.values()) {
      if (f.userId === userId && f.shortId.toLowerCase() === needle) {
        return { ...f };
      }
    }
    return null;
  }

  async deleteByUser(userId: string, shortId: string): Promise<UserFileRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, f] of this.files.entries()) {
      if (f.userId === userId && f.shortId.toLowerCase() === needle) {
        this.files.delete(id);
        return { ...f };
      }
    }
    return null;
  }

  async getQuotaSummary(userId: string): Promise<{ count: number; totalBytes: number }> {
    let count = 0;
    let totalBytes = 0;
    for (const f of this.files.values()) {
      if (f.userId === userId) {
        count += 1;
        totalBytes += f.sizeBytes;
      }
    }
    return { count, totalBytes };
  }
}
