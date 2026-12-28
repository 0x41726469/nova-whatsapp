import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { BoundedCache } from '../utils/bounded-cache.js';
import { getWibDateParts } from './wib-time.js';

export const LOCAL_QUOTES: ReadonlyArray<{ text: string; author: string }> = [
  { text: 'Kesederhanaan adalah kecanggihan tertinggi.', author: 'Leonardo da Vinci' },
  { text: 'Kode yang baik adalah dokumentasinya sendiri yang terbaik.', author: 'Steve McConnell' },
  { text: 'Langkah kecil setiap hari mengalahkan niat besar yang tertunda.', author: 'Anonim' },
  { text: 'Uji asumsi sebelum menguji kesabaran.', author: 'Anonim' },
  { text: 'Belajar tidak pernah menghabiskan pikiran.', author: 'Leonardo da Vinci' },
  { text: 'Kejelasan mengalahkan kepintaran yang rumit.', author: 'Anonim' },
];

export const LOCAL_FACTS: readonly string[] = [
  'Madu alami tidak pernah basi; madu berusia ribuan tahun di makam Mesir kuno masih layak konsumsi.',
  'Gurita memiliki tiga jantung dan darah berwarna biru karena berbasis tembaga (hemocyanin).',
  'Jaringan komputer ARPANET mengirim pesan pertamanya ("LO") pada tahun 1969.',
  'Venus berotasi sangat lambat sehingga satu harinya lebih panjang daripada satu tahunnya.',
  'Pisang secara botani termasuk buah beri (berry), sedangkan stroberi bukan.',
  'Bahasa pemrograman TypeScript pertama kali dirilis ke publik oleh Microsoft pada Oktober 2012.',
];

export const TRUTH_DECK: readonly string[] = [
  'Apa kebiasaan kecil yang paling sering kamu lakukan saat sedang gugup?',
  'Hal paling memalukan apa yang pernah kamu lakukan di depan umum?',
  'Siapa orang terakhir yang kamu chat sebelum membuka grup ini?',
  'Apa skill baru yang paling ingin kamu kuasai tahun ini?',
  'Pernahkah kamu pura-pura sibuk demi menghindari obrolan?',
];

export const DARE_DECK: readonly string[] = [
  'Kirim stiker paling random yang kamu punya di chat ini!',
  'Ketik satu kalimat pujian tulus untuk orang yang terakhir chat sebelum kamu.',
  'Gunakan huruf kapital semua untuk 2 pesan berikutnya (tanpa spam).',
  'Ceritakan satu fun fact tentang dirimu dalam 1 kalimat.',
  'Kirim emoji favoritmu dan jelaskan alasannya dalam 5 kata.',
];

export interface TriviaQuestion {
  question: string;
  options: [string, string, string, string];
  answerIndex: 0 | 1 | 2 | 3;
  category: string;
}

export const TRIVIA_DECK: readonly TriviaQuestion[] = [
  {
    category: 'Teknologi',
    question: 'Protokol apa yang digunakan untuk mengamankan lalu lintas HTTPS?',
    options: ['FTP', 'TLS/SSL', 'ICMP', 'ARP'],
    answerIndex: 1,
  },
  {
    category: 'Geografi',
    question: 'Kota mana yang berada di zona waktu WITA?',
    options: ['Jakarta', 'Makassar', 'Jayapura', 'Medan'],
    answerIndex: 1,
  },
  {
    category: 'Sains',
    question: 'Unsur kimia dengan simbol "Au" adalah?',
    options: ['Perak', 'Aluminium', 'Emas', 'Argon'],
    answerIndex: 2,
  },
  {
    category: 'Pemrograman',
    question: 'Struktur data mana yang bekerja dengan prinsip FIFO (First-In, First-Out)?',
    options: ['Stack', 'Queue', 'Binary Tree', 'Hash Set'],
    answerIndex: 1,
  },
  {
    category: 'Astronomi',
    question: 'Planet terbesar di Tata Surya adalah?',
    options: ['Saturnus', 'Neptunus', 'Jupiter', 'Uranus'],
    answerIndex: 2,
  },
  {
    category: 'Jaringan',
    question: 'Port standar untuk protokol HTTPS adalah?',
    options: ['22', '80', '443', '8080'],
    answerIndex: 2,
  },
];

export const WORDLE_WORDS: readonly string[] = [
  'RUMAH',
  'BUKAN',
  'MINUM',
  'MAKAN',
  'JALAN',
  'SINAR',
  'HUJAN',
  'BINTANG'.slice(0, 5), // 'BINTA' avoided; use clean 5-letter words below
  'DUNIA',
  'KABAR',
  'SUARA',
  'KARYA',
  'WAKTU',
  'CAKRA',
  'SURYA',
].filter((w) => w.length === 5 && w !== 'BINTA');

export const ZODIAC_SIGNS: ReadonlyArray<{
  key: string;
  label: string;
  dates: string;
  themes: readonly string[];
}> = [
  { key: 'aries', label: 'Aries', dates: '21 Mar - 19 Apr', themes: ['Energi baru mendorong inisiatif.', 'Fokus pada satu prioritas utama.'] },
  { key: 'taurus', label: 'Taurus', dates: '20 Apr - 20 Mei', themes: ['Konsistensi membawa hasil nyata.', 'Jaga keseimbangan kerja dan istirahat.'] },
  { key: 'gemini', label: 'Gemini', dates: '21 Mei - 20 Jun', themes: ['Komunikasi terbuka membuka peluang.', 'Catat ide kreatif sebelum lupa.'] },
  { key: 'cancer', label: 'Cancer', dates: '21 Jun - 22 Jul', themes: ['Intuisi sedang tajam hari ini.', 'Luangkan waktu untuk orang terdekat.'] },
  { key: 'leo', label: 'Leo', dates: '23 Jul - 22 Agu', themes: ['Kepercayaan diri menginspirasi tim.', 'Dengarkan masukan dengan lapang dada.'] },
  { key: 'virgo', label: 'Virgo', dates: '23 Agu - 22 Sep', themes: ['Detail kecil membuat perbedaan besar.', 'Rapikan daftar tugas yang tertunda.'] },
  { key: 'libra', label: 'Libra', dates: '23 Sep - 22 Okt', themes: ['Harmoni muncul dari kompromi adil.', 'Ambil keputusan tanpa ragu berlebihan.'] },
  { key: 'scorpio', label: 'Scorpio', dates: '23 Okt - 21 Nov', themes: ['Ketekunan menembus tantangan sulit.', 'Jaga privasi dan rencana jangka panjang.'] },
  { key: 'sagittarius', label: 'Sagittarius', dates: '22 Nov - 21 Des', themes: ['Eksplorasi hal baru memberi semangat.', 'Periksa ulang detail sebelum berangkat.'] },
  { key: 'capricorn', label: 'Capricorn', dates: '22 Des - 19 Jan', themes: ['Disiplin hari ini membuahkan hasil.', 'Investasi waktu pada skill terbayar.'] },
  { key: 'aquarius', label: 'Aquarius', dates: '20 Jan - 18 Feb', themes: ['Perspektif unik menemukan solusi baru.', 'Kolaborasi memberi sudut pandang segar.'] },
  { key: 'pisces', label: 'Pisces', dates: '19 Feb - 20 Mar', themes: ['Kreativitas mengalir dengan tenang.', 'Tetapkan batas waktu agar tetap fokus.'] },
];

export async function fetchQuoteWithFallback(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ text: string; author: string; source: 'api' | 'local' }> {
  try {
    const res = await fetchImpl('https://zenquotes.io/api/random', {
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const parsed = z
        .array(z.object({ q: z.string().min(1), a: z.string().min(1) }))
        .safeParse(await res.json());
      if (parsed.success && parsed.data[0]) {
        return {
          text: parsed.data[0].q.trim().slice(0, 400),
          author: parsed.data[0].a.trim().slice(0, 80),
          source: 'api',
        };
      }
    }
  } catch {
    // Fail-soft to curated local deck
  }
  const pick = LOCAL_QUOTES[randomInt(0, LOCAL_QUOTES.length)]!;
  return { ...pick, source: 'local' };
}

export async function fetchFactWithFallback(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ text: string; source: 'api' | 'local' }> {
  try {
    const res = await fetchImpl('https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', {
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const parsed = z.object({ text: z.string().min(1) }).safeParse(await res.json());
      if (parsed.success) {
        return { text: parsed.data.text.trim().slice(0, 450), source: 'api' };
      }
    }
  } catch {
    // Fail-soft to curated local deck
  }
  return {
    text: LOCAL_FACTS[randomInt(0, LOCAL_FACTS.length)]!,
    source: 'local',
  };
}

export function getDailyHoroscope(
  signInput: string,
  now: Date = new Date(),
): {
  label: string;
  dates: string;
  dateStr: string;
  message: string;
  luckyNumber: number;
} | null {
  const needle = signInput.trim().toLowerCase();
  const sign = ZODIAC_SIGNS.find((z) => z.key === needle);
  if (!sign) return null;

  const wib = getWibDateParts(now);
  let seed = 0;
  for (const ch of `${wib.dateStr}:${sign.key}`) {
    seed = (seed * 31 + ch.charCodeAt(0)) % 100_000;
  }
  const message = sign.themes[seed % sign.themes.length]!;
  const luckyNumber = (seed % 99) + 1;
  return {
    label: sign.label,
    dates: sign.dates,
    dateStr: wib.dateStr,
    message,
    luckyNumber,
  };
}

export type RpsMove = 'rock' | 'paper' | 'scissors';

const RPS_ALIASES: Record<string, RpsMove> = {
  rock: 'rock',
  batu: 'rock',
  r: 'rock',
  paper: 'paper',
  kertas: 'paper',
  p: 'paper',
  scissors: 'scissors',
  gunting: 'scissors',
  s: 'scissors',
};

const RPS_LABELS: Record<RpsMove, string> = {
  rock: '🪨 Batu',
  paper: '📄 Kertas',
  scissors: '✂️ Gunting',
};

export function parseRpsMove(raw: string): RpsMove | null {
  return RPS_ALIASES[raw.trim().toLowerCase()] ?? null;
}

export function resolveRpsRound(
  playerMove: RpsMove,
  botMove: RpsMove = (['rock', 'paper', 'scissors'] as const)[randomInt(0, 3)]!,
): {
  playerMove: RpsMove;
  botMove: RpsMove;
  playerLabel: string;
  botLabel: string;
  outcome: 'win' | 'lose' | 'draw';
} {
  let outcome: 'win' | 'lose' | 'draw' = 'draw';
  if (playerMove !== botMove) {
    const wins =
      (playerMove === 'rock' && botMove === 'scissors') ||
      (playerMove === 'paper' && botMove === 'rock') ||
      (playerMove === 'scissors' && botMove === 'paper');
    outcome = wins ? 'win' : 'lose';
  }
  return {
    playerMove,
    botMove,
    playerLabel: RPS_LABELS[playerMove],
    botLabel: RPS_LABELS[botMove],
    outcome,
  };
}

export interface TriviaSession {
  chatId: string;
  question: TriviaQuestion;
  startedBy: string;
  expiresAt: number;
}

export class TriviaSessionManager {
  private readonly sessions = new BoundedCache<string, TriviaSession>(200);
  private readonly ttlMs: number;
  private readonly nowFn: () => number;

  constructor(ttlMs = 180_000, nowFn: () => number = () => Date.now()) {
    this.ttlMs = ttlMs;
    this.nowFn = nowFn;
  }

  getActive(chatId: string): TriviaSession | null {
    const session = this.sessions.get(chatId);
    if (!session) return null;
    if (this.nowFn() >= session.expiresAt) {
      this.sessions.delete(chatId);
      return null;
    }
    return session;
  }

  start(chatId: string, startedBy: string, customQuestion?: TriviaQuestion): TriviaSession {
    const q = customQuestion ?? TRIVIA_DECK[randomInt(0, TRIVIA_DECK.length)]!;
    const session: TriviaSession = {
      chatId,
      question: q,
      startedBy,
      expiresAt: this.nowFn() + this.ttlMs,
    };
    this.sessions.set(chatId, session);
    return session;
  }

  clear(chatId: string): void {
    this.sessions.delete(chatId);
  }
}

export interface WordleSession {
  chatId: string;
  targetWord: string;
  guesses: Array<{ word: string; pattern: string }>;
  maxAttempts: number;
  startedBy: string;
  expiresAt: number;
}

export function evaluateWordleGuess(guessRaw: string, targetRaw: string): string {
  const guess = guessRaw.toUpperCase();
  const target = targetRaw.toUpperCase();
  const result = ['⬛', '⬛', '⬛', '⬛', '⬛'];
  const remainingCounts = new Map<string, number>();

  for (let i = 0; i < 5; i++) {
    const g = guess[i]!;
    const t = target[i]!;
    if (g === t) {
      result[i] = '🟩';
    } else {
      remainingCounts.set(t, (remainingCounts.get(t) ?? 0) + 1);
    }
  }

  for (let i = 0; i < 5; i++) {
    if (result[i] === '🟩') continue;
    const g = guess[i]!;
    const count = remainingCounts.get(g) ?? 0;
    if (count > 0) {
      result[i] = '🟨';
      remainingCounts.set(g, count - 1);
    }
  }

  return result.join('');
}

export class WordleSessionManager {
  private readonly sessions = new BoundedCache<string, WordleSession>(200);
  private readonly ttlMs: number;
  private readonly nowFn: () => number;

  constructor(ttlMs = 600_000, nowFn: () => number = () => Date.now()) {
    this.ttlMs = ttlMs;
    this.nowFn = nowFn;
  }

  getActive(chatId: string): WordleSession | null {
    const session = this.sessions.get(chatId);
    if (!session) return null;
    if (this.nowFn() >= session.expiresAt) {
      this.sessions.delete(chatId);
      return null;
    }
    return session;
  }

  start(chatId: string, startedBy: string, customWord?: string): WordleSession {
    const word = (customWord ?? WORDLE_WORDS[randomInt(0, WORDLE_WORDS.length)]!).toUpperCase();
    const session: WordleSession = {
      chatId,
      targetWord: word,
      guesses: [],
      maxAttempts: 6,
      startedBy,
      expiresAt: this.nowFn() + this.ttlMs,
    };
    this.sessions.set(chatId, session);
    return session;
  }

  clear(chatId: string): void {
    this.sessions.delete(chatId);
  }
}
