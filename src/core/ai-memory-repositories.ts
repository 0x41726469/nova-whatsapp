import { randomUUID } from 'node:crypto';
import type {
  AIMemoryRepository,
  AIPersonaRecord,
  AIPersonaRepository,
  AIUserMemoryRecord,
} from './repositories.js';

export class InMemoryAIMemoryRepository implements AIMemoryRepository {
  private readonly items = new Map<string, AIUserMemoryRecord>();

  async addMemory(input: {
    shortId: string;
    userId: string;
    fact: string;
  }): Promise<AIUserMemoryRecord> {
    const now = new Date().toISOString();
    const record: AIUserMemoryRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      fact: input.fact,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string): Promise<AIUserMemoryRecord[]> {
    return Array.from(this.items.values())
      .filter((m) => m.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((m) => ({ ...m }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, m] of this.items.entries()) {
      if (m.userId === userId && m.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }

  async clearByUser(userId: string): Promise<number> {
    let removed = 0;
    for (const [id, m] of this.items.entries()) {
      if (m.userId === userId) {
        this.items.delete(id);
        removed++;
      }
    }
    return removed;
  }
}

export class InMemoryAIPersonaRepository implements AIPersonaRepository {
  private readonly items = new Map<string, AIPersonaRecord>();

  async createPersona(input: {
    shortId: string;
    userId: string;
    name: string;
    systemPrompt: string;
  }): Promise<AIPersonaRecord> {
    const now = new Date().toISOString();
    const record: AIPersonaRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      name: input.name,
      systemPrompt: input.systemPrompt,
      isActive: false,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return { ...record };
  }

  async listByUser(userId: string): Promise<AIPersonaRecord[]> {
    return Array.from(this.items.values())
      .filter((p) => p.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((p) => ({ ...p }));
  }

  async getActiveByUser(userId: string): Promise<AIPersonaRecord | null> {
    for (const p of this.items.values()) {
      if (p.userId === userId && p.isActive) {
        return { ...p };
      }
    }
    return null;
  }

  async setActiveByUser(userId: string, shortId: string | null): Promise<boolean> {
    const needle = shortId?.trim().toLowerCase() ?? null;
    let found = needle === null;
    for (const p of this.items.values()) {
      if (p.userId !== userId) continue;
      if (needle !== null && p.shortId.toLowerCase() === needle) {
        p.isActive = true;
        found = true;
      } else {
        p.isActive = false;
      }
      p.updatedAt = new Date().toISOString();
    }
    return found;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, p] of this.items.entries()) {
      if (p.userId === userId && p.shortId.toLowerCase() === needle) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }
}
