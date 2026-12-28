import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import {
  ssrfSafePinnedFetch,
  type PinnedFetchOptions,
  type PinnedFetchResponse,
} from '../utils/ssrf-guard.js';

export type MonitorFetchFn = (
  url: string,
  options?: PinnedFetchOptions,
) => Promise<PinnedFetchResponse>;

export interface ParsedFeedItem {
  guid: string;
  title: string;
  link: string;
  pubDate: string | null;
}

export interface ParsedFeedResult {
  feedTitle: string;
  items: ParsedFeedItem[];
}

export interface NormalizedWebSnapshot {
  hash: string;
  snippet: string;
}

export interface ExtractedPrice {
  price: number;
  currency: string;
  source: 'jsonld' | 'meta' | 'text';
}

export function decodeBasicEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d{1,6});/g, (_, dec: string) => {
      const code = Number(dec);
      return Number.isInteger(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function sanitizeText(raw: unknown, maxLen = 200): string {
  if (typeof raw !== 'string') {
    if (typeof raw === 'number') return String(raw);
    if (raw && typeof raw === 'object' && '#text' in raw) {
      return sanitizeText((raw as { '#text': unknown })['#text'], maxLen);
    }
    return '';
  }
  const withoutTags = raw.replace(/<[^>]*>/g, ' ');
  const decoded = decodeBasicEntities(withoutTags);
  const cleaned = decoded.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, maxLen);
}

export function parseRssOrAtomFeed(xmlText: string): ParsedFeedResult {
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(xmlText)) {
    throw new Error('XML rejected: DOCTYPE and ENTITY declarations are not allowed.');
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    processEntities: false,
    htmlEntities: false,
    trimValues: true,
  });

  const parsed = parser.parse(xmlText) as {
    rss?: {
      channel?: {
        title?: unknown;
        item?: unknown;
      };
    };
    feed?: {
      title?: unknown;
      entry?: unknown;
    };
  };

  // RSS 2.0
  if (parsed.rss?.channel) {
    const channel = parsed.rss.channel;
    const feedTitle = sanitizeText(channel.title, 120) || 'RSS Feed';
    const rawItems = Array.isArray(channel.item)
      ? channel.item
      : channel.item
        ? [channel.item]
        : [];

    const items: ParsedFeedItem[] = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const title = sanitizeText(item.title, 180) || '(No title)';
      const link = sanitizeText(item.link, 500);
      const guidRaw = sanitizeText(item.guid, 300) || link || title;
      const pubDate = sanitizeText(item.pubDate, 80) || null;
      if (guidRaw) {
        items.push({ guid: guidRaw, title, link, pubDate });
      }
    }
    return { feedTitle, items };
  }

  // Atom 1.0
  if (parsed.feed) {
    const feed = parsed.feed;
    const feedTitle = sanitizeText(feed.title, 120) || 'Atom Feed';
    const rawEntries = Array.isArray(feed.entry)
      ? feed.entry
      : feed.entry
        ? [feed.entry]
        : [];

    const items: ParsedFeedItem[] = [];
    for (const raw of rawEntries) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as Record<string, unknown>;
      const title = sanitizeText(entry.title, 180) || '(No title)';

      let link = '';
      if (typeof entry.link === 'string') {
        link = sanitizeText(entry.link, 500);
      } else if (Array.isArray(entry.link)) {
        const alt =
          entry.link.find(
            (l) => l && typeof l === 'object' && (l as Record<string, unknown>)['@_rel'] === 'alternate',
          ) ?? entry.link[0];
        if (alt && typeof alt === 'object') {
          link = sanitizeText((alt as Record<string, unknown>)['@_href'], 500);
        }
      } else if (entry.link && typeof entry.link === 'object') {
        link = sanitizeText((entry.link as Record<string, unknown>)['@_href'], 500);
      }

      const guidRaw = sanitizeText(entry.id, 300) || link || title;
      const pubDate =
        sanitizeText(entry.updated, 80) || sanitizeText(entry.published, 80) || null;
      if (guidRaw) {
        items.push({ guid: guidRaw, title, link, pubDate });
      }
    }
    return { feedTitle, items };
  }

  throw new Error('Unrecognized feed format (expected RSS 2.0 or Atom XML).');
}

export function normalizeHtmlForChangeMonitor(htmlText: string): NormalizedWebSnapshot {
  const stripped = htmlText
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');

  const normalized = decodeBasicEntities(stripped)
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const hash = createHash('sha256').update(normalized, 'utf8').digest('hex');
  const snippet = normalized.slice(0, 280);
  return { hash, snippet };
}

function parseNumericPrice(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[^\d.,]/g, '');
  if (!cleaned) return null;

  // Handle Indonesian thousand-separator format like 1.250.000 or 1.250.000,00
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(cleaned)) {
    const intPart = cleaned.split(',')[0]!.replace(/\./g, '');
    const num = Number(intPart);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }

  // Handle comma thousand-separator like 1,250,000 or 49.99
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(cleaned)) {
    const intPart = cleaned.split('.')[0]!.replace(/,/g, '');
    const num = Number(intPart);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }

  const normalized = cleaned.replace(/,/g, '');
  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num);
}

function findJsonLdOffer(node: unknown): { price: number; currency: string } | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findJsonLdOffer(item);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  if ('offers' in obj && obj.offers) {
    const offers = Array.isArray(obj.offers) ? obj.offers : [obj.offers];
    for (const offer of offers) {
      if (!offer || typeof offer !== 'object') continue;
      const o = offer as Record<string, unknown>;
      const price = parseNumericPrice(o.price ?? o.lowPrice);
      if (price !== null) {
        const currency =
          typeof o.priceCurrency === 'string' && o.priceCurrency.trim()
            ? o.priceCurrency.trim().toUpperCase().slice(0, 8)
            : 'IDR';
        return { price, currency };
      }
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      const found = findJsonLdOffer(val);
      if (found) return found;
    }
  }
  return null;
}

export function extractPriceFromHtml(htmlText: string): ExtractedPrice | null {
  // 1. JSON-LD
  const ldMatches = htmlText.matchAll(
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );
  for (const m of ldMatches) {
    const rawJson = m[1]?.trim();
    if (!rawJson) continue;
    try {
      const parsed: unknown = JSON.parse(rawJson);
      const found = findJsonLdOffer(parsed);
      if (found) {
        return { ...found, source: 'jsonld' };
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // 2. Meta tags (product:price:amount / og:price:amount)
  const metaPriceMatch =
    /<meta\b[^>]*?(?:property|name)=["'](?:product:price:amount|og:price:amount|price)["'][^>]*?content=["']([^"']+)["'][^>]*>/i.exec(
      htmlText,
    ) ??
    /<meta\b[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["'](?:product:price:amount|og:price:amount|price)["'][^>]*>/i.exec(
      htmlText,
    );
  if (metaPriceMatch?.[1]) {
    const price = parseNumericPrice(metaPriceMatch[1]);
    if (price !== null) {
      const curMatch =
        /<meta\b[^>]*?(?:property|name)=["'](?:product:price:currency|og:price:currency|priceCurrency)["'][^>]*?content=["']([^"']+)["'][^>]*>/i.exec(
          htmlText,
        );
      const currency = curMatch?.[1]?.trim().toUpperCase().slice(0, 8) || 'IDR';
      return { price, currency, source: 'meta' };
    }
  }

  // 3. Visible text pattern (IDR / Rp / USD)
  const textOnly = normalizeHtmlForChangeMonitor(htmlText).snippet + ' ' +
    htmlText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 15000);
  const rpMatch = /\b(?:Rp\.?|IDR)\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,10})\b/i.exec(textOnly);
  if (rpMatch?.[1]) {
    const price = parseNumericPrice(rpMatch[1]);
    if (price !== null) {
      return { price, currency: 'IDR', source: 'text' };
    }
  }

  const usdMatch = /\$\s*([0-9]{1,6}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/.exec(textOnly);
  if (usdMatch?.[1]) {
    const price = parseNumericPrice(usdMatch[1]);
    if (price !== null) {
      return { price, currency: 'USD', source: 'text' };
    }
  }

  return null;
}

export async function fetchMonitorUrl(
  rawUrl: string,
  fetchImpl: MonitorFetchFn = ssrfSafePinnedFetch,
): Promise<PinnedFetchResponse> {
  const res = await fetchImpl(rawUrl, {
    method: 'GET',
    timeoutMs: 10_000,
    maxRedirects: 4,
    maxBytes: 768 * 1024,
    headers: {
      'User-Agent': 'NOVA-WhatsApp-Bot/1.0 (Monitor)',
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, */*',
    },
  });
  if (res.status < 200 || res.status >= 400) {
    throw new Error(`HTTP ${res.status} from target URL`);
  }
  return res;
}
