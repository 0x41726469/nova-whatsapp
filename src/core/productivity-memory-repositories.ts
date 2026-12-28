import { randomUUID } from 'node:crypto';
import type {
  BookmarkRecord,
  BookmarkRepository,
  CountdownRecord,
  CountdownRepository,
  DailyBriefingRecord,
  DailyBriefingRepository,
  NoteRecord,
  NoteRepository,
  PomodoroPhase,
  PomodoroRepository,
  PomodoroSessionRecord,
  TodoPriority,
  TodoRecord,
  TodoRepository,
} from './repositories.js';

export class InMemoryTodoRepository implements TodoRepository {
  private readonly items = new Map<string, TodoRecord>();

  async createTodo(input: {
    shortId: string;
    userId: string;
    title: string;
    category?: string;
    priority?: TodoPriority;
    dueAt?: Date | null;
  }): Promise<TodoRecord> {
    const now = new Date().toISOString();
    const record: TodoRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      title: input.title,
      category: input.category ?? 'general',
      priority: input.priority ?? 'medium',
      dueAt: input.dueAt ? input.dueAt.toISOString() : null,
      isDone: false,
      doneAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record };
  }

  async listByUser(
    userId: string,
    filter?: { status?: 'active' | 'done' | 'all'; category?: string },
  ): Promise<TodoRecord[]> {
    const status = filter?.status ?? 'active';
    const cat = filter?.category?.toLowerCase();
    return Array.from(this.items.values())
      .filter((t) => {
        if (t.userId !== userId) return false;
        if (status === 'active' && t.isDone) return false;
        if (status === 'done' && !t.isDone) return false;
        if (cat && t.category.toLowerCase() !== cat) return false;
        return true;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((t) => ({ ...t }));
  }

  async markDone(userId: string, shortId: string): Promise<TodoRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const t of this.items.values()) {
      if (t.userId === userId && t.shortId.toLowerCase() === needle) {
        t.isDone = true;
        t.doneAt = new Date().toISOString();
        t.updatedAt = new Date().toISOString();
        return { ...t };
      }
    }
    return null;
  }

  async updateTitle(userId: string, shortId: string, title: string): Promise<TodoRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const t of this.items.values()) {
      if (t.userId === userId && t.shortId.toLowerCase() === needle) {
        t.title = title;
        t.updatedAt = new Date().toISOString();
        return { ...t };
      }
    }
    return null;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, t] of this.items.entries()) {
      if (t.userId === userId && t.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }
}

export class InMemoryNoteRepository implements NoteRepository {
  private readonly items = new Map<string, NoteRecord>();

  async createNote(input: {
    shortId: string;
    userId: string;
    title: string;
    content: string;
    tags?: string[];
  }): Promise<NoteRecord> {
    const now = new Date().toISOString();
    const record: NoteRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      title: input.title,
      content: input.content,
      tags: [...(input.tags ?? [])],
      isPinned: false,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record, tags: [...record.tags] };
  }

  async listByUser(userId: string, limit = 20): Promise<NoteRecord[]> {
    return Array.from(this.items.values())
      .filter((n) => n.userId === userId)
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      })
      .slice(0, limit)
      .map((n) => ({ ...n, tags: [...n.tags] }));
  }

  async getByUser(userId: string, shortId: string): Promise<NoteRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const n of this.items.values()) {
      if (n.userId === userId && n.shortId.toLowerCase() === needle) {
        return { ...n, tags: [...n.tags] };
      }
    }
    return null;
  }

  async searchByUser(userId: string, query: string): Promise<NoteRecord[]> {
    const q = query.trim().toLowerCase();
    return Array.from(this.items.values())
      .filter(
        (n) =>
          n.userId === userId &&
          (n.title.toLowerCase().includes(q) ||
            n.content.toLowerCase().includes(q) ||
            n.tags.some((t) => t.toLowerCase().includes(q))),
      )
      .map((n) => ({ ...n, tags: [...n.tags] }));
  }

  async togglePin(userId: string, shortId: string): Promise<NoteRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const n of this.items.values()) {
      if (n.userId === userId && n.shortId.toLowerCase() === needle) {
        n.isPinned = !n.isPinned;
        n.updatedAt = new Date().toISOString();
        return { ...n, tags: [...n.tags] };
      }
    }
    return null;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, n] of this.items.entries()) {
      if (n.userId === userId && n.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }
}

export class InMemoryCountdownRepository implements CountdownRepository {
  private readonly items = new Map<string, CountdownRecord>();

  async createCountdown(input: {
    shortId: string;
    userId: string;
    chatId: string;
    title: string;
    targetAt: Date;
    notifyOnReach?: boolean;
  }): Promise<CountdownRecord> {
    const now = new Date().toISOString();
    const record: CountdownRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      chatId: input.chatId,
      title: input.title,
      targetAt: input.targetAt.toISOString(),
      notifyOnReach: input.notifyOnReach ?? true,
      notifiedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string): Promise<CountdownRecord[]> {
    return Array.from(this.items.values())
      .filter((c) => c.userId === userId)
      .sort((a, b) => new Date(a.targetAt).getTime() - new Date(b.targetAt).getTime())
      .map((c) => ({ ...c }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, c] of this.items.entries()) {
      if (c.userId === userId && c.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }

  async listDueCountdowns(nowIso: string, limit = 10): Promise<CountdownRecord[]> {
    const nowMs = new Date(nowIso).getTime();
    return Array.from(this.items.values())
      .filter(
        (c) =>
          c.notifyOnReach &&
          c.notifiedAt === null &&
          new Date(c.targetAt).getTime() <= nowMs,
      )
      .slice(0, limit)
      .map((c) => ({ ...c }));
  }

  async markNotified(id: string, notifiedAtIso: string): Promise<void> {
    const item = this.items.get(id);
    if (item) {
      item.notifiedAt = notifiedAtIso;
      item.updatedAt = notifiedAtIso;
    }
  }
}

export class InMemoryPomodoroRepository implements PomodoroRepository {
  private readonly items = new Map<string, PomodoroSessionRecord>();

  async getActiveByUser(userId: string): Promise<PomodoroSessionRecord | null> {
    for (const s of this.items.values()) {
      if (s.userId === userId && s.isActive) {
        return { ...s };
      }
    }
    return null;
  }

  async startSession(input: {
    userId: string;
    chatId: string;
    label: string | null;
    workMinutes: number;
    breakMinutes: number;
    roundsTotal: number;
    phaseEndsAt: Date;
  }): Promise<PomodoroSessionRecord> {
    for (const s of this.items.values()) {
      if (s.userId === input.userId && s.isActive) {
        s.isActive = false;
        s.phase = 'cancelled';
        s.updatedAt = new Date().toISOString();
      }
    }
    const now = new Date().toISOString();
    const record: PomodoroSessionRecord = {
      id: randomUUID(),
      userId: input.userId,
      chatId: input.chatId,
      label: input.label,
      phase: 'work',
      workMinutes: input.workMinutes,
      breakMinutes: input.breakMinutes,
      roundsTotal: input.roundsTotal,
      roundsDone: 0,
      phaseEndsAt: input.phaseEndsAt.toISOString(),
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record };
  }

  async stopActiveByUser(userId: string): Promise<PomodoroSessionRecord | null> {
    for (const s of this.items.values()) {
      if (s.userId === userId && s.isActive) {
        s.isActive = false;
        s.phase = 'cancelled';
        s.updatedAt = new Date().toISOString();
        return { ...s };
      }
    }
    return null;
  }

  async listDueSessions(nowIso: string, limit = 10): Promise<PomodoroSessionRecord[]> {
    const nowMs = new Date(nowIso).getTime();
    return Array.from(this.items.values())
      .filter((s) => s.isActive && new Date(s.phaseEndsAt).getTime() <= nowMs)
      .slice(0, limit)
      .map((s) => ({ ...s }));
  }

  async updateSessionState(
    id: string,
    update: {
      phase: PomodoroPhase;
      roundsDone: number;
      phaseEndsAt: Date;
      isActive: boolean;
    },
  ): Promise<void> {
    const s = this.items.get(id);
    if (s) {
      s.phase = update.phase;
      s.roundsDone = update.roundsDone;
      s.phaseEndsAt = update.phaseEndsAt.toISOString();
      s.isActive = update.isActive;
      s.updatedAt = new Date().toISOString();
    }
  }
}

export class InMemoryDailyBriefingRepository implements DailyBriefingRepository {
  private readonly items = new Map<string, DailyBriefingRecord>();

  async getByUser(userId: string): Promise<DailyBriefingRecord | null> {
    const item = this.items.get(userId);
    return item ? { ...item } : null;
  }

  async upsertSettings(
    userId: string,
    input: {
      chatId: string;
      enabled: boolean;
      sendTimeWib?: string;
      includeWeatherCity?: string | null;
    },
  ): Promise<DailyBriefingRecord> {
    const now = new Date().toISOString();
    const prev = this.items.get(userId);
    const next: DailyBriefingRecord = {
      userId,
      chatId: input.chatId,
      enabled: input.enabled,
      sendTimeWib: input.sendTimeWib ?? prev?.sendTimeWib ?? '07:00',
      includeWeatherCity:
        input.includeWeatherCity !== undefined
          ? input.includeWeatherCity
          : (prev?.includeWeatherCity ?? null),
      lastSentDate: prev?.lastSentDate ?? null,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    };
    this.items.set(userId, next);
    return { ...next };
  }

  async listDueBriefings(
    currentTimeWib: string,
    todayDateWib: string,
  ): Promise<DailyBriefingRecord[]> {
    return Array.from(this.items.values())
      .filter(
        (b) =>
          b.enabled &&
          b.sendTimeWib <= currentTimeWib &&
          b.lastSentDate !== todayDateWib,
      )
      .map((b) => ({ ...b }));
  }

  async markSent(userId: string, dateWib: string): Promise<boolean> {
    const b = this.items.get(userId);
    if (!b || b.lastSentDate === dateWib) {
      return false;
    }
    b.lastSentDate = dateWib;
    b.updatedAt = new Date().toISOString();
    return true;
  }
}

export class InMemoryBookmarkRepository implements BookmarkRepository {
  private readonly items = new Map<string, BookmarkRecord>();

  async createBookmark(input: {
    shortId: string;
    userId: string;
    title: string;
    url: string;
    tags?: string[];
  }): Promise<BookmarkRecord> {
    const now = new Date().toISOString();
    const record: BookmarkRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      title: input.title,
      url: input.url,
      tags: [...(input.tags ?? [])],
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record, tags: [...record.tags] };
  }

  async listByUser(userId: string, query?: string): Promise<BookmarkRecord[]> {
    const q = query?.trim().toLowerCase();
    return Array.from(this.items.values())
      .filter((b) => {
        if (b.userId !== userId) return false;
        if (!q) return true;
        return (
          b.title.toLowerCase().includes(q) ||
          b.url.toLowerCase().includes(q) ||
          b.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((b) => ({ ...b, tags: [...b.tags] }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, b] of this.items.entries()) {
      if (b.userId === userId && b.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }
}
