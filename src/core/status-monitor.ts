export type StatusEntryKind = 'personal' | 'group' | 'channel';
export type StatusContentType = 'text' | 'image' | 'video' | 'audio' | 'other';

export interface StatusEntry {
  id: string;
  senderJid: string;
  senderDisplay: string;
  chatId: string;
  kind: StatusEntryKind;
  contentType: StatusContentType;
  snippet: string;
  timestampMs: number;
}

export interface StatusMonitorOptions {
  enabled?: boolean;
  autoRead?: boolean;
  bufferSize?: number;
}

export function maskJidForDisplay(jid: string): string {
  const clean = jid.trim();
  const atIdx = clean.indexOf('@');
  const local = atIdx >= 0 ? clean.slice(0, atIdx) : clean;
  const domain = atIdx >= 0 ? clean.slice(atIdx) : '';
  if (local.length <= 4) {
    return `***${domain}`;
  }
  return `${local.slice(0, 3)}***${local.slice(-2)}${domain}`;
}

export class StatusMonitorService {
  private enabled: boolean;
  private autoRead: boolean;
  private readonly bufferSize: number;
  private readonly entries: StatusEntry[] = [];

  constructor(options: StatusMonitorOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.autoRead = options.autoRead ?? false;
    this.bufferSize = Math.max(1, Math.min(200, options.bufferSize ?? 50));
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isAutoReadEnabled(): boolean {
    return this.autoRead;
  }

  setAutoRead(autoRead: boolean): void {
    this.autoRead = autoRead;
  }

  getBufferSize(): number {
    return this.bufferSize;
  }

  recordStatus(entry: Omit<StatusEntry, 'senderDisplay'> & { senderDisplay?: string }): void {
    if (!this.enabled) {
      return;
    }

    const normalized: StatusEntry = {
      ...entry,
      senderDisplay: entry.senderDisplay ?? maskJidForDisplay(entry.senderJid),
      snippet: entry.snippet.slice(0, 120),
    };

    if (this.entries.length >= this.bufferSize) {
      this.entries.shift();
    }
    this.entries.push(normalized);
  }

  list(limit = 15): StatusEntry[] {
    const safeLimit = Math.max(1, Math.min(this.bufferSize, limit));
    return this.entries.slice(-safeLimit).reverse();
  }

  count(): number {
    return this.entries.length;
  }

  clear(): number {
    const removed = this.entries.length;
    this.entries.length = 0;
    return removed;
  }
}
