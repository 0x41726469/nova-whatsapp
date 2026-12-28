import { BoundedCache } from '../utils/bounded-cache.js';
import { redactSecrets } from '../utils/log-buffer.js';

export interface MusicTrackResult {
  title: string;
  artist: string;
  album: string;
  durationSec: number | null;
  releaseYear: string | null;
  genre: string | null;
  previewUrl: string | null;
  trackUrl: string | null;
  source: 'itunes' | 'deezer';
}

export interface LyricsResult {
  title: string;
  artist: string;
  album: string | null;
  lyrics: string;
  truncated: boolean;
  source: 'lrclib' | 'lyrics.ovh';
}

type FetchFn = typeof fetch;

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_LYRICS_CHARS = 3_500;

export class MusicLookupService {
  private readonly musicCache = new BoundedCache<string, MusicTrackResult[]>(100);
  private readonly lyricsCache = new BoundedCache<string, LyricsResult>(100);
  private readonly fetchImpl: FetchFn;
  private readonly timeoutMs: number;

  constructor(options?: { fetchImpl?: FetchFn; timeoutMs?: number }) {
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async searchMusic(query: string): Promise<MusicTrackResult[]> {
    const clean = query.trim();
    if (!clean) return [];

    const cacheKey = clean.toLowerCase();
    const cached = this.musicCache.get(cacheKey);
    if (cached) return cached;

    const itunesResults = await this.searchItunes(clean).catch(() => []);
    if (itunesResults.length > 0) {
      this.musicCache.set(cacheKey, itunesResults);
      return itunesResults;
    }

    const deezerResults = await this.searchDeezer(clean).catch(() => []);
    if (deezerResults.length > 0) {
      this.musicCache.set(cacheKey, deezerResults);
      return deezerResults;
    }

    return [];
  }

  async searchLyrics(query: string): Promise<LyricsResult | null> {
    const clean = query.trim();
    if (!clean) return null;

    const cacheKey = clean.toLowerCase();
    const cached = this.lyricsCache.get(cacheKey);
    if (cached) return cached;

    const lrclib = await this.fetchLrcLib(clean).catch(() => null);
    if (lrclib) {
      this.lyricsCache.set(cacheKey, lrclib);
      return lrclib;
    }

    // Fallback: if query contains "artist - title" or via iTunes metadata -> lyrics.ovh
    const parsed = this.splitArtistTitle(clean);
    let artist = parsed?.artist ?? '';
    let title = parsed?.title ?? '';

    if (!artist || !title) {
      const tracks = await this.searchMusic(clean).catch(() => []);
      if (tracks[0]) {
        artist = tracks[0].artist;
        title = tracks[0].title;
      }
    }

    if (artist && title) {
      const ovh = await this.fetchLyricsOvh(artist, title).catch(() => null);
      if (ovh) {
        this.lyricsCache.set(cacheKey, ovh);
        return ovh;
      }
    }

    return null;
  }

  private async searchItunes(query: string): Promise<MusicTrackResult[]> {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=5`;
    const res = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { Accept: 'application/json, text/javascript' },
    });
    if (!res.ok) {
      throw new Error(`iTunes HTTP ${res.status}`);
    }
    const rawText = await res.text();
    const parsed = JSON.parse(rawText) as {
      results?: Array<{
        trackName?: string;
        artistName?: string;
        collectionName?: string;
        trackTimeMillis?: number;
        releaseDate?: string;
        primaryGenreName?: string;
        previewUrl?: string;
        trackViewUrl?: string;
      }>;
    };

    return (parsed.results ?? [])
      .filter((item) => item.trackName && item.artistName)
      .slice(0, 5)
      .map((item) => ({
        title: String(item.trackName),
        artist: String(item.artistName),
        album: item.collectionName ? String(item.collectionName) : '-',
        durationSec:
          typeof item.trackTimeMillis === 'number' && item.trackTimeMillis > 0
            ? Math.round(item.trackTimeMillis / 1000)
            : null,
        releaseYear: item.releaseDate ? String(item.releaseDate).slice(0, 4) : null,
        genre: item.primaryGenreName ? String(item.primaryGenreName) : null,
        previewUrl: item.previewUrl ? String(item.previewUrl) : null,
        trackUrl: item.trackViewUrl ? String(item.trackViewUrl) : null,
        source: 'itunes',
      }));
  }

  private async searchDeezer(query: string): Promise<MusicTrackResult[]> {
    const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`;
    const res = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Deezer HTTP ${res.status}`);
    }
    const parsed = (await res.json()) as {
      data?: Array<{
        title?: string;
        artist?: { name?: string };
        album?: { title?: string };
        duration?: number;
        preview?: string;
        link?: string;
      }>;
    };

    return (parsed.data ?? [])
      .filter((item) => item.title && item.artist?.name)
      .slice(0, 5)
      .map((item) => ({
        title: String(item.title),
        artist: String(item.artist?.name),
        album: item.album?.title ? String(item.album.title) : '-',
        durationSec: typeof item.duration === 'number' && item.duration > 0 ? item.duration : null,
        releaseYear: null,
        genre: null,
        previewUrl: item.preview ? String(item.preview) : null,
        trackUrl: item.link ? String(item.link) : null,
        source: 'deezer',
      }));
  }

  private async fetchLrcLib(query: string): Promise<LyricsResult | null> {
    const url = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
    const res = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'nova-whatsapp-bot/1.0',
      },
    });
    if (!res.ok) {
      throw new Error(redactSecrets(`LRCLIB HTTP ${res.status}`));
    }

    const items = (await res.json()) as Array<{
      trackName?: string;
      artistName?: string;
      albumName?: string;
      plainLyrics?: string | null;
      syncedLyrics?: string | null;
    }>;

    const match = items.find((item) => (item.plainLyrics ?? '').trim().length > 0)
      ?? items.find((item) => (item.syncedLyrics ?? '').trim().length > 0);

    if (!match) return null;

    let text = (match.plainLyrics ?? '').trim();
    if (!text && match.syncedLyrics) {
      text = match.syncedLyrics
        .split(/\r?\n/)
        .map((line) => line.replace(/^\[\d{2}:\d{2}(?:\.\d{1,3})?\]\s*/, '').trim())
        .filter(Boolean)
        .join('\n');
    }
    if (!text) return null;

    const { body, truncated } = this.truncateLyrics(text);
    return {
      title: match.trackName ?? query,
      artist: match.artistName ?? 'Unknown',
      album: match.albumName ?? null,
      lyrics: body,
      truncated,
      source: 'lrclib',
    };
  }

  private async fetchLyricsOvh(artist: string, title: string): Promise<LyricsResult | null> {
    const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
    const res = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return null;
    }
    const parsed = (await res.json()) as { lyrics?: string };
    const text = (parsed.lyrics ?? '').trim();
    if (!text) return null;

    const { body, truncated } = this.truncateLyrics(text);
    return {
      title,
      artist,
      album: null,
      lyrics: body,
      truncated,
      source: 'lyrics.ovh',
    };
  }

  private splitArtistTitle(input: string): { artist: string; title: string } | null {
    const parts = input.split(/\s+[-–]\s+/);
    if (parts.length >= 2 && parts[0]?.trim() && parts[1]?.trim()) {
      return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
    }
    return null;
  }

  private truncateLyrics(raw: string): { body: string; truncated: boolean } {
    const normalized = raw.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (normalized.length <= MAX_LYRICS_CHARS) {
      return { body: normalized, truncated: false };
    }
    return {
      body: `${normalized.slice(0, MAX_LYRICS_CHARS).trimEnd()}\n\n... _(lirik dipotong karena terlalu panjang)_`,
      truncated: true,
    };
  }
}

export function formatDuration(seconds: number | null): string {
  if (!seconds || seconds <= 0) return '-';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
