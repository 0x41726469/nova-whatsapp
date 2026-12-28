export interface WibDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekdayIndex: number; // 0 = Sun .. 6 = Sat
  dateStr: string; // YYYY-MM-DD in Asia/Jakarta
  timeStr: string; // HH:MM in Asia/Jakarta
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const wibFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Jakarta',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  weekday: 'short',
  hour12: false,
});

export function getWibDateParts(date: Date = new Date()): WibDateParts {
  const parts = wibFormatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value;
    }
  }

  const year = Number(map.year ?? 1970);
  const month = Number(map.month ?? 1);
  const day = Number(map.day ?? 1);
  const rawHour = Number(map.hour ?? 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.minute ?? 0);
  const second = Number(map.second ?? 0);
  const weekdayIndex = WEEKDAY_MAP[map.weekday ?? 'Sun'] ?? 0;

  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekdayIndex,
    dateStr: `${year}-${pad(month)}-${pad(day)}`,
    timeStr: `${pad(hour)}:${pad(minute)}`,
  };
}

export function makeWibDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): Date {
  const pad = (n: number) => String(n).padStart(2, '0');
  return new Date(
    `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+07:00`,
  );
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseWibDateTimeInput(raw: string): Date {
  const trimmed = raw.trim();
  const fullMatch = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/.exec(trimmed);
  if (fullMatch) {
    const dt = makeWibDate(
      Number(fullMatch[1]),
      Number(fullMatch[2]),
      Number(fullMatch[3]),
      Number(fullMatch[4]),
      Number(fullMatch[5]),
      0,
    );
    if (Number.isNaN(dt.getTime())) {
      throw new Error('Tanggal atau jam WIB tidak valid.');
    }
    return dt;
  }

  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const dt = makeWibDate(
      Number(dateOnlyMatch[1]),
      Number(dateOnlyMatch[2]),
      Number(dateOnlyMatch[3]),
      9,
      0,
      0,
    );
    if (Number.isNaN(dt.getTime())) {
      throw new Error('Tanggal WIB tidak valid.');
    }
    return dt;
  }

  throw new Error('Format tanggal tidak valid. Gunakan YYYY-MM-DD atau YYYY-MM-DD HH:MM (WIB).');
}

const RECURRENCE_UNIT_MS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export function normalizeRecurrenceRule(rawRule: string): string {
  const rule = rawRule.trim().toLowerCase();
  if (rule === 'daily' || rule === 'weekdays') {
    return rule;
  }

  if (rule.startsWith('weekly:')) {
    const dow = Number(rule.slice('weekly:'.length));
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) {
      throw new Error('Aturan weekly harus weekly:<0-6> (0=Minggu .. 6=Sabtu).');
    }
    return `weekly:${dow}`;
  }

  if (rule.startsWith('monthly:')) {
    const dom = Number(rule.slice('monthly:'.length));
    if (!Number.isInteger(dom) || dom < 1 || dom > 31) {
      throw new Error('Aturan monthly harus monthly:<1-31>.');
    }
    return `monthly:${dom}`;
  }

  if (rule.startsWith('interval:')) {
    const spec = rule.slice('interval:'.length);
    const match = /^(\d+)([smhd])$/.exec(spec);
    if (!match) {
      throw new Error('Aturan interval harus interval:<angka><s|m|h|d>, mis. interval:2h.');
    }
    const amount = Number(match[1]);
    const unitMs = RECURRENCE_UNIT_MS[match[2]!]!;
    const totalMs = amount * unitMs;
    if (totalMs < 60_000 || totalMs > 90 * 86_400_000) {
      throw new Error('Interval recurring minimal 1m dan maksimal 90d.');
    }
    return `interval:${amount}${match[2]}`;
  }

  throw new Error(
    'Aturan recurrence tidak valid. Gunakan: daily, weekdays, weekly:<0-6>, monthly:<1-31>, atau interval:<1m..90d>.',
  );
}

/**
 * Computes the next run Date in Asia/Jakarta (+07:00) strictly after `nowDate`,
 * preventing burst catch-ups if the bot was offline for a long period.
 */
export function computeNextRecurrenceRunAt(
  rawRule: string,
  anchorDate: Date,
  nowDate: Date = new Date(),
): Date {
  const rule = normalizeRecurrenceRule(rawRule);
  const nowMs = nowDate.getTime();
  const anchorWib = getWibDateParts(anchorDate);

  if (rule.startsWith('interval:')) {
    const spec = rule.slice('interval:'.length);
    const match = /^(\d+)([smhd])$/.exec(spec)!;
    const intervalMs = Number(match[1]) * RECURRENCE_UNIT_MS[match[2]!]!;
    const baseMs = anchorDate.getTime();
    if (baseMs > nowMs) {
      return new Date(baseMs + intervalMs);
    }
    const steps = Math.floor((nowMs - baseMs) / intervalMs) + 1;
    return new Date(baseMs + steps * intervalMs);
  }

  const nowWib = getWibDateParts(nowDate);
  let y = nowWib.year;
  let m = nowWib.month;
  let d = nowWib.day;

  if (rule === 'daily') {
    let candidate = makeWibDate(y, m, d, anchorWib.hour, anchorWib.minute, 0);
    if (candidate.getTime() <= nowMs) {
      candidate = new Date(candidate.getTime() + 86_400_000);
    }
    return candidate;
  }

  if (rule === 'weekdays') {
    let candidate = makeWibDate(y, m, d, anchorWib.hour, anchorWib.minute, 0);
    for (let i = 0; i < 10; i++) {
      const wib = getWibDateParts(candidate);
      if (candidate.getTime() > nowMs && wib.weekdayIndex >= 1 && wib.weekdayIndex <= 5) {
        return candidate;
      }
      candidate = new Date(candidate.getTime() + 86_400_000);
    }
    return candidate;
  }

  if (rule.startsWith('weekly:')) {
    const targetDow = Number(rule.slice('weekly:'.length));
    let candidate = makeWibDate(y, m, d, anchorWib.hour, anchorWib.minute, 0);
    for (let i = 0; i < 14; i++) {
      const wib = getWibDateParts(candidate);
      if (candidate.getTime() > nowMs && wib.weekdayIndex === targetDow) {
        return candidate;
      }
      candidate = new Date(candidate.getTime() + 86_400_000);
    }
    return candidate;
  }

  // monthly:<1-31> with end-of-month clamping (e.g., 31 -> 28/29 in Feb)
  const targetDom = Number(rule.slice('monthly:'.length));
  for (let offset = 0; offset < 24; offset++) {
    const totalMonths = (y * 12 + (m - 1)) + offset;
    const candY = Math.floor(totalMonths / 12);
    const candM = (totalMonths % 12) + 1;
    const clampedDay = Math.min(targetDom, daysInMonth(candY, candM));
    const candidate = makeWibDate(candY, candM, clampedDay, anchorWib.hour, anchorWib.minute, 0);
    if (candidate.getTime() > nowMs) {
      return candidate;
    }
  }

  return new Date(nowMs + 30 * 86_400_000);
}
