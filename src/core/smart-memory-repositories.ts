import { randomUUID } from 'node:crypto';
import type {
  CalendarEventRecord,
  CalendarEventRepository,
  KnowledgeBaseEntryRecord,
  KnowledgeBaseRepository,
  VoiceNoteRecord,
  VoiceNoteRepository,
} from './repositories.js';

export class InMemoryCalendarEventRepository implements CalendarEventRepository {
  private readonly events = new Map<string, CalendarEventRecord>();

  async upsertEvent(input: {
    shortId: string;
    userId: string;
    uid: string;
    title: string;
    description?: string | null;
    location?: string | null;
    startAt: Date;
    endAt?: Date | null;
    allDay?: boolean;
  }): Promise<{ event: CalendarEventRecord; created: boolean }> {
    const now = new Date().toISOString();
    for (const existing of this.events.values()) {
      if (existing.userId === input.userId && existing.uid === input.uid) {
        existing.title = input.title;
        existing.description = input.description ?? null;
        existing.location = input.location ?? null;
        existing.startAt = input.startAt.toISOString();
        existing.endAt = input.endAt ? input.endAt.toISOString() : null;
        existing.allDay = input.allDay ?? false;
        existing.updatedAt = now;
        return { event: { ...existing }, created: false };
      }
    }

    const record: CalendarEventRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      uid: input.uid,
      title: input.title,
      description: input.description ?? null,
      location: input.location ?? null,
      startAt: input.startAt.toISOString(),
      endAt: input.endAt ? input.endAt.toISOString() : null,
      allDay: input.allDay ?? false,
      createdAt: now,
      updatedAt: now,
    };
    this.events.set(record.id, record);
    return { event: { ...record }, created: true };
  }

  async listByUser(
    userId: string,
    range?: { fromIso?: string; toIso?: string },
  ): Promise<CalendarEventRecord[]> {
    return Array.from(this.events.values())
      .filter((e) => {
        if (e.userId !== userId) return false;
        if (range?.fromIso && e.startAt < range.fromIso) return false;
        if (range?.toIso && e.startAt > range.toIso) return false;
        return true;
      })
      .sort((a, b) => a.startAt.localeCompare(b.startAt))
      .map((e) => ({ ...e }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, e] of this.events.entries()) {
      if (e.userId === userId && e.shortId.toLowerCase() === needle) {
        this.events.delete(id);
        return true;
      }
    }
    return false;
  }
}

export class InMemoryVoiceNoteRepository implements VoiceNoteRepository {
  private readonly notes = new Map<string, VoiceNoteRecord>();

  async createVoiceNote(input: {
    shortId: string;
    userId: string;
    title?: string | null;
    transcript?: string | null;
    durationSec?: number | null;
    storageName?: string | null;
    mimeType?: string | null;
  }): Promise<VoiceNoteRecord> {
    const now = new Date().toISOString();
    const record: VoiceNoteRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      title: input.title ?? null,
      transcript: input.transcript ?? null,
      durationSec: input.durationSec ?? null,
      storageName: input.storageName ?? null,
      mimeType: input.mimeType ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.notes.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string): Promise<VoiceNoteRecord[]> {
    return Array.from(this.notes.values())
      .filter((v) => v.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((v) => ({ ...v }));
  }

  async getByUser(userId: string, shortId: string): Promise<VoiceNoteRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const v of this.notes.values()) {
      if (v.userId === userId && v.shortId.toLowerCase() === needle) {
        return { ...v };
      }
    }
    return null;
  }

  async searchByUser(userId: string, query: string): Promise<VoiceNoteRecord[]> {
    const q = query.trim().toLowerCase();
    return Array.from(this.notes.values())
      .filter(
        (v) =>
          v.userId === userId &&
          ((v.title?.toLowerCase().includes(q) ?? false) ||
            (v.transcript?.toLowerCase().includes(q) ?? false)),
      )
      .map((v) => ({ ...v }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<VoiceNoteRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, v] of this.notes.entries()) {
      if (v.userId === userId && v.shortId.toLowerCase() === needle) {
        this.notes.delete(id);
        return { ...v };
      }
    }
    return null;
  }
}

export class InMemoryKnowledgeBaseRepository implements KnowledgeBaseRepository {
  private readonly entries = new Map<string, KnowledgeBaseEntryRecord>();

  async createEntry(input: {
    shortId: string;
    userId: string;
    title: string;
    content: string;
    sourceUrl?: string | null;
    tags?: string[];
  }): Promise<KnowledgeBaseEntryRecord> {
    const now = new Date().toISOString();
    const record: KnowledgeBaseEntryRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      title: input.title,
      content: input.content,
      sourceUrl: input.sourceUrl ?? null,
      tags: [...(input.tags ?? [])],
      createdAt: now,
      updatedAt: now,
    };
    this.entries.set(record.id, record);
    return { ...record, tags: [...record.tags] };
  }

  async listByUser(userId: string): Promise<KnowledgeBaseEntryRecord[]> {
    return Array.from(this.entries.values())
      .filter((k) => k.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((k) => ({ ...k, tags: [...k.tags] }));
  }

  async getByUser(userId: string, shortId: string): Promise<KnowledgeBaseEntryRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const k of this.entries.values()) {
      if (k.userId === userId && k.shortId.toLowerCase() === needle) {
        return { ...k, tags: [...k.tags] };
      }
    }
    return null;
  }

  async searchByUser(userId: string, query: string): Promise<KnowledgeBaseEntryRecord[]> {
    const q = query.trim().toLowerCase();
    return Array.from(this.entries.values())
      .filter(
        (k) =>
          k.userId === userId &&
          (k.title.toLowerCase().includes(q) ||
            k.content.toLowerCase().includes(q) ||
            k.tags.some((t) => t.toLowerCase().includes(q))),
      )
      .map((k) => ({ ...k, tags: [...k.tags] }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, k] of this.entries.entries()) {
      if (k.userId === userId && k.shortId.toLowerCase() === needle) {
        this.entries.delete(id);
        return true;
      }
    }
    return false;
  }
}
