import { z } from 'zod';
import {
  computeNextRecurrenceRunAt,
  getWibDateParts,
  makeWibDate,
} from '../../core/wib-time.js';

export const MAX_ICS_BYTES = 512 * 1024;
export const MAX_LINK_HTML_BYTES = 512 * 1024;

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function foldIcsLine(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [];
  chunks.push(line.slice(0, 75));
  let idx = 75;
  while (idx < line.length) {
    chunks.push(` ${line.slice(idx, idx + 74)}`);
    idx += 74;
  }
  return chunks.join('\r\n');
}

function formatIcsUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

export interface ExportableCalendarEvent {
  uid: string;
  title: string;
  description: string | null;
  location: string | null;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
}

export function exportEventsToIcs(events: readonly ExportableCalendarEvent[]): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//NOVA WhatsApp Bot//Calendar//EN',
    'CALSCALE:GREGORIAN',
  ];

  const stamp = formatIcsUtc(new Date());
  for (const ev of events) {
    lines.push('BEGIN:VEVENT');
    lines.push(foldIcsLine(`UID:${escapeIcsText(ev.uid)}`));
    lines.push(`DTSTAMP:${stamp}`);
    const start = new Date(ev.startAt);
    if (ev.allDay) {
      const wib = getWibDateParts(start);
      lines.push(`DTSTART;VALUE=DATE:${wib.dateStr.replace(/-/g, '')}`);
    } else {
      lines.push(`DTSTART:${formatIcsUtc(start)}`);
    }
    if (ev.endAt) {
      lines.push(`DTEND:${formatIcsUtc(new Date(ev.endAt))}`);
    }
    lines.push(foldIcsLine(`SUMMARY:${escapeIcsText(ev.title)}`));
    if (ev.description) {
      lines.push(foldIcsLine(`DESCRIPTION:${escapeIcsText(ev.description)}`));
    }
    if (ev.location) {
      lines.push(foldIcsLine(`LOCATION:${escapeIcsText(ev.location)}`));
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

export interface ParsedIcsEvent {
  uid: string;
  title: string;
  description: string | null;
  location: string | null;
  startAt: Date;
  endAt: Date | null;
  allDay: boolean;
}

function parseIcsDateValue(rawVal: string): { date: Date; allDay: boolean } | null {
  const clean = rawVal.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(clean);
  if (dateOnly) {
    return {
      date: makeWibDate(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), 0, 0, 0),
      allDay: true,
    };
  }
  const dtMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(clean);
  if (!dtMatch) return null;
  const [, y, m, d, hh, mm, ss, z] = dtMatch;
  if (z) {
    return {
      date: new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`),
      allDay: false,
    };
  }
  return {
    date: makeWibDate(Number(y), Number(m), Number(d), Number(hh), Number(mm), Number(ss)),
    allDay: false,
  };
}

export function parseIcsEvents(rawIcs: string): ParsedIcsEvent[] {
  if (Buffer.byteLength(rawIcs, 'utf8') > MAX_ICS_BYTES) {
    throw new Error('File .ics melebihi batas maksimal 512 KB.');
  }

  const unfolded = rawIcs.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const events: ParsedIcsEvent[] = [];
  let current: Record<string, string> | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === 'BEGIN:VEVENT') {
      current = {};
      continue;
    }
    if (trimmed === 'END:VEVENT') {
      if (current && current.SUMMARY && current.DTSTART) {
        const parsedStart = parseIcsDateValue(current.DTSTART);
        if (parsedStart && !Number.isNaN(parsedStart.date.getTime())) {
          const parsedEnd = current.DTEND ? parseIcsDateValue(current.DTEND) : null;
          events.push({
            uid: current.UID ? unescapeIcsText(current.UID) : `ics-${events.length}-${parsedStart.date.getTime()}`,
            title: unescapeIcsText(current.SUMMARY).slice(0, 150),
            description: current.DESCRIPTION ? unescapeIcsText(current.DESCRIPTION).slice(0, 1000) : null,
            location: current.LOCATION ? unescapeIcsText(current.LOCATION).slice(0, 200) : null,
            startAt: parsedStart.date,
            endAt: parsedEnd && !Number.isNaN(parsedEnd.date.getTime()) ? parsedEnd.date : null,
            allDay: parsedStart.allDay,
          });
        }
      }
      current = null;
      continue;
    }
    if (current) {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const keyPart = line.slice(0, colonIdx).split(';')[0]!.toUpperCase();
        const valPart = line.slice(colonIdx + 1);
        current[keyPart] = valPart;
      }
    }
  }

  return events;
}

export interface SmartReminderParsed {
  runAt: Date;
  message: string;
  recurrenceRule: string | null;
}

const WEEKDAY_NAMES: Record<string, number> = {
  minggu: 0,
  sunday: 0,
  senin: 1,
  monday: 1,
  selasa: 2,
  tuesday: 2,
  rabu: 3,
  wednesday: 3,
  kamis: 4,
  thursday: 4,
  jumat: 5,
  friday: 5,
  sabtu: 6,
  saturday: 6,
};

const DAY_PART_REGEX = '(pagi|siang|sore|malam|subuh)';

function applyDayPartToHour(rawHour: number, dayPartRaw: string | undefined): number {
  if (!dayPartRaw) return rawHour;
  const part = dayPartRaw.toLowerCase();
  if (rawHour > 12) return rawHour; // Already 24-hour format (13..23)

  if (part === 'subuh' || part === 'pagi') {
    return rawHour === 12 ? 0 : rawHour;
  }
  if (part === 'siang') {
    if (rawHour === 12) return 12;
    return rawHour >= 1 && rawHour <= 5 ? rawHour + 12 : rawHour;
  }
  if (part === 'sore') {
    if (rawHour === 12) return 12;
    return rawHour >= 1 && rawHour <= 11 ? rawHour + 12 : rawHour;
  }
  if (part === 'malam') {
    if (rawHour === 12) return 0; // "jam 12 malam" = 00:00 WIB
    if (rawHour >= 1 && rawHour <= 3) return rawHour; // "jam 1/2/3 malam" = 01:00/02:00/03:00 WIB (dini hari)
    return rawHour >= 4 && rawHour <= 11 ? rawHour + 12 : rawHour;
  }
  return rawHour;
}

export function parseSmartReminderInput(
  rawInput: string,
  now: Date = new Date(),
): SmartReminderParsed | null {
  const input = rawInput.trim();
  if (!input) return null;

  // 1. Recurring: "tiap hari jam 07:00 <msg>" / "tiap hari jam 7 malam <msg>"
  const recMatch = new RegExp(
    `^(?:tiap|setiap|every)\\s+(hari|day|weekday|weekdays|senin|selasa|rabu|kamis|jumat|sabtu|minggu)\\s+(?:jam|pukul|at)?\\s*(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s+${DAY_PART_REGEX})?\\s+(.+)$`,
    'i',
  ).exec(input);
  if (recMatch) {
    const freq = recMatch[1]!.toLowerCase();
    const rawHh = Number(recMatch[2]);
    const mm = Number(recMatch[3] ?? 0);
    const dayPart = recMatch[4];
    const msg = recMatch[5]!.trim();
    const hh = applyDayPartToHour(rawHh, dayPart);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || !msg) return null;

    let rule = 'daily';
    if (freq === 'weekday' || freq === 'weekdays') {
      rule = 'weekdays';
    } else if (freq !== 'hari' && freq !== 'day' && WEEKDAY_NAMES[freq] !== undefined) {
      rule = `weekly:${WEEKDAY_NAMES[freq]}`;
    }

    const nowWib = getWibDateParts(now);
    const anchor = makeWibDate(nowWib.year, nowWib.month, nowWib.day, hh, mm, 0);
    const runAt =
      rule === 'daily' && anchor.getTime() > now.getTime()
        ? anchor
        : computeNextRecurrenceRunAt(rule, anchor, now);

    return { runAt, message: msg, recurrenceRule: rule };
  }

  // 2. Relative: "2 jam lagi <msg>", "30 menit lagi <msg>", "in 2 hours <msg>"
  const relIdMatch = /^(\d+)\s+(detik|menit|jam|hari)\s+lagi\s+(.+)$/i.exec(input);
  const relEnMatch = /^in\s+(\d+)\s+(seconds?|minutes?|hours?|days?)\s+(.+)$/i.exec(input);
  const rel = relIdMatch ?? relEnMatch;
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const msg = rel[3]!.trim();
    if (!Number.isFinite(amount) || amount <= 0 || !msg) return null;
    const msPerUnit =
      unit.startsWith('detik') || unit.startsWith('sec')
        ? 1000
        : unit.startsWith('menit') || unit.startsWith('min')
          ? 60_000
          : unit.startsWith('jam') || unit.startsWith('hour')
            ? 3_600_000
            : 86_400_000;
    const totalMs = amount * msPerUnit;
    if (totalMs < 30_000 || totalMs > 90 * 86_400_000) return null;
    return { runAt: new Date(now.getTime() + totalMs), message: msg, recurrenceRule: null };
  }

  // 3. Day + time: "besok jam 9 malam <msg>", "nanti jam 8 malam <msg>", "lusa 14:30 <msg>"
  const dayMatch = new RegExp(
    `^(hari ini|today|nanti|besok|tomorrow|lusa|minggu|senin|selasa|rabu|kamis|jumat|sabtu|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\\s+(?:depan|next))?\\s+(?:jam|pukul|at)?\\s*(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s+${DAY_PART_REGEX})?\\s+(.+)$`,
    'i',
  ).exec(input);
  if (dayMatch) {
    const dayWord = dayMatch[1]!.toLowerCase();
    const rawHh = Number(dayMatch[2]);
    const mm = Number(dayMatch[3] ?? 0);
    const dayPart = dayMatch[4];
    const msg = dayMatch[5]!.trim();
    const hh = applyDayPartToHour(rawHh, dayPart);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || !msg) return null;

    const nowWib = getWibDateParts(now);
    let offsetDays = 0;
    if (dayWord === 'besok' || dayWord === 'tomorrow') {
      offsetDays = 1;
    } else if (dayWord === 'lusa') {
      offsetDays = 2;
    } else if (dayWord !== 'hari ini' && dayWord !== 'today' && dayWord !== 'nanti') {
      const targetDow = WEEKDAY_NAMES[dayWord];
      if (targetDow === undefined) return null;
      offsetDays = (targetDow - nowWib.weekdayIndex + 7) % 7;
      if (offsetDays === 0) offsetDays = 7;
    }

    const baseAnchor = makeWibDate(nowWib.year, nowWib.month, nowWib.day, hh, mm, 0);
    let runAt = new Date(baseAnchor.getTime() + offsetDays * 86_400_000);
    if (dayWord === 'nanti' && runAt.getTime() <= now.getTime()) {
      runAt = new Date(runAt.getTime() + 86_400_000);
    }
    if (runAt.getTime() <= now.getTime()) return null;
    return { runAt, message: msg, recurrenceRule: null };
  }

  // 4. Time first (with optional trailing day word): "jam 7 malam <msg>", "jam 7 malam besok futsal", "jam 12 malam tidur"
  const trailingDayRegex =
    '(hari ini|today|besok|tomorrow|lusa|minggu|senin|selasa|rabu|kamis|jumat|sabtu|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\\s+(?:depan|next))?';
  const timeOnlyMatch = new RegExp(
    `^(?:jam|pukul)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s+${DAY_PART_REGEX})?(?:\\s+${trailingDayRegex})?\\s+(.+)$`,
    'i',
  ).exec(input);
  if (timeOnlyMatch) {
    const rawHh = Number(timeOnlyMatch[1]);
    const mm = Number(timeOnlyMatch[2] ?? 0);
    const dayPart = timeOnlyMatch[3];
    const trailingDayWord = timeOnlyMatch[4]?.toLowerCase();
    const msg = timeOnlyMatch[5]!.trim();
    const hh = applyDayPartToHour(rawHh, dayPart);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || !msg) return null;

    const nowWib = getWibDateParts(now);
    const baseAnchor = makeWibDate(nowWib.year, nowWib.month, nowWib.day, hh, mm, 0);

    if (trailingDayWord) {
      let offsetDays = 0;
      if (trailingDayWord === 'besok' || trailingDayWord === 'tomorrow') {
        offsetDays = 1;
      } else if (trailingDayWord === 'lusa') {
        offsetDays = 2;
      } else if (trailingDayWord !== 'hari ini' && trailingDayWord !== 'today') {
        const targetDow = WEEKDAY_NAMES[trailingDayWord];
        if (targetDow === undefined) return null;
        offsetDays = (targetDow - nowWib.weekdayIndex + 7) % 7;
        if (offsetDays === 0) offsetDays = 7;
      }
      const runAt = new Date(baseAnchor.getTime() + offsetDays * 86_400_000);
      if (runAt.getTime() <= now.getTime()) return null;
      return { runAt, message: msg, recurrenceRule: null };
    }

    const runAt =
      baseAnchor.getTime() > now.getTime()
        ? baseAnchor
        : new Date(baseAnchor.getTime() + 86_400_000);
    return { runAt, message: msg, recurrenceRule: null };
  }

  return null;
}

const ACTION_VERBS_REGEX =
  /\b(beli|kirim|cek|buat|bikin|update|fix|bayar|rapat|hubungi|follow\s*up|todo|review|submit|prepare|check|send|daftar|siapkan|selesaikan|lapor|upload|download)\b/i;

export function extractTasksHeuristic(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const tasks: string[] = [];
  for (const line of lines) {
    const isBullet = /^([-*•]|\d+[.)]|\[[ xX]?\])\s+/.test(line);
    if (isBullet || ACTION_VERBS_REGEX.test(line)) {
      const cleaned = line
        .replace(/^([-*•]|\d+[.)]|\[[ xX]?\])\s+/, '')
        .trim()
        .slice(0, 180);
      if (cleaned.length >= 3) {
        tasks.push(cleaned);
      }
    }
    if (tasks.length >= 10) break;
  }

  return tasks;
}

export const aiTaskArraySchema = z.object({
  tasks: z.array(z.string().trim().min(2).max(180)).max(10),
});

export function extractFirstHttpUrl(text: string): string | null {
  const match = /https?:\/\/[^\s<>"'`]+/i.exec(text);
  return match ? match[0] : null;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function extractMetaTag(html: string, attrName: string, attrVal: string): string | null {
  const regex = new RegExp(
    `<meta[^>]*${attrName}\\s*=\\s*["']${attrVal}["'][^>]*content\\s*=\\s*["']([^"']+)["'][^>]*>|<meta[^>]*content\\s*=\\s*["']([^"']+)["'][^>]*${attrName}\\s*=\\s*["']${attrVal}["'][^>]*>`,
    'i',
  );
  const m = regex.exec(html);
  const raw = m?.[1] ?? m?.[2];
  return raw ? decodeHtmlEntities(raw).trim() : null;
}

export interface LinkMetadataResult {
  finalUrl: string;
  title: string;
  description: string | null;
  canonicalUrl: string | null;
  bodyExcerpt: string;
}

export function extractHtmlMetadata(html: string, finalUrl: string): LinkMetadataResult {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const ogTitle = extractMetaTag(html, 'property', 'og:title');
  const rawTitle = ogTitle || (titleMatch ? decodeHtmlEntities(titleMatch[1]!).trim() : '');
  const title = rawTitle.replace(/\s+/g, ' ').slice(0, 150) || finalUrl;

  const description =
    extractMetaTag(html, 'property', 'og:description') ??
    extractMetaTag(html, 'name', 'description');

  const canonicalMatch =
    /<link[^>]*rel\s*=\s*["']canonical["'][^>]*href\s*=\s*["']([^"']+)["'][^>]*>/i.exec(html);
  const canonicalUrl = canonicalMatch?.[1]?.trim() ?? null;

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const bodyExcerpt = decodeHtmlEntities(stripped).replace(/\s+/g, ' ').trim().slice(0, 2500);

  return {
    finalUrl,
    title,
    description: description ? description.slice(0, 300) : null,
    canonicalUrl,
    bodyExcerpt,
  };
}

export interface KbSearchItem {
  source: 'kb' | 'note' | 'journal' | 'bookmark';
  shortId: string;
  title: string;
  snippet: string;
  score: number;
}

export function scoreKbSearchItems(
  query: string,
  candidates: ReadonlyArray<Omit<KbSearchItem, 'score'>>,
): KbSearchItem[] {
  const terms = query
    .toLowerCase()
    .split(/[\s.,?!:;"'()[\]{}]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (terms.length === 0) return [];

  const scored: KbSearchItem[] = [];
  for (const item of candidates) {
    const haystackTitle = item.title.toLowerCase();
    const haystackBody = item.snippet.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (haystackTitle.includes(term)) score += 3;
      if (haystackBody.includes(term)) score += 1;
    }
    if (score > 0) {
      scored.push({ ...item, score });
    }
  }

  return scored.sort((a, b) => b.score - a.score);
}
