import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

export class SSRFError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SSRFError';
  }
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family: number }>>;

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isBlockedIpv4(ip: string): string | null {
  const octets = parseIpv4Octets(ip);
  if (!octets) {
    return 'Invalid IPv4 address';
  }
  const [a, b] = octets;

  if (a === 0) return 'Unspecified network (0.0.0.0/8) is blocked';
  if (a === 10) return 'Private RFC1918 network (10.0.0.0/8) is blocked';
  if (a === 100 && b >= 64 && b <= 127) return 'Carrier-grade NAT (100.64.0.0/10) is blocked';
  if (a === 127) return 'Loopback (127.0.0.0/8) is blocked';
  if (a === 169 && b === 254) return 'Link-local/metadata (169.254.0.0/16) is blocked';
  if (a === 172 && b >= 16 && b <= 31) return 'Private RFC1918 network (172.16.0.0/12) is blocked';
  if (a === 192 && b === 168) return 'Private RFC1918 network (192.168.0.0/16) is blocked';
  if (a >= 224 && a <= 239) return 'Multicast (224.0.0.0/4) is blocked';
  if (a >= 240) return 'Reserved/broadcast (240.0.0.0/4) is blocked';

  return null;
}

function expandIpv6ToHextets(rawIp: string): number[] | null {
  const zoneIndex = rawIp.indexOf('%');
  const ip = (zoneIndex === -1 ? rawIp : rawIp.slice(0, zoneIndex)).toLowerCase();

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseGroupSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const result: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Octets(token);
        if (!v4) return null;
        result.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        result.push(Number.parseInt(token, 16));
      }
    }
    return result;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseGroupSegment(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroupSegment(doubleColonParts[0]!);
  const right = parseGroupSegment(doubleColonParts[1]!);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(ip: string): string | null {
  const hextets = expandIpv6ToHextets(ip);
  if (!hextets) {
    return 'Invalid IPv6 address';
  }

  const allZero = hextets.every((h) => h === 0);
  if (allZero) {
    return 'Unspecified IPv6 address (::) is blocked';
  }

  const isLoopback =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0 &&
    hextets[6] === 0 &&
    hextets[7] === 1;
  if (isLoopback) {
    return 'IPv6 loopback (::1) is blocked';
  }

  const isIpv4Mapped =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff;
  if (isIpv4Mapped) {
    const h6 = hextets[6]!;
    const h7 = hextets[7]!;
    const mappedV4 = `${(h6 >> 8) & 0xff}.${h6 & 0xff}.${(h7 >> 8) & 0xff}.${h7 & 0xff}`;
    return isBlockedIpv4(mappedV4);
  }

  const first = hextets[0]!;
  if ((first & 0xfe00) === 0xfc00) {
    return 'IPv6 unique local address (fc00::/7) is blocked';
  }
  if ((first & 0xffc0) === 0xfe80) {
    return 'IPv6 link-local address (fe80::/10) is blocked';
  }
  if ((first & 0xff00) === 0xff00) {
    return 'IPv6 multicast address (ff00::/8) is blocked';
  }

  return null;
}

/**
 * Returns a rejection reason if an IP address is private, loopback, link-local, CGNAT, or reserved;
 * returns null if the IP is safe/public.
 */
export function isBlockedIp(ip: string): string | null {
  const family = isIP(ip);
  if (family === 4) {
    return isBlockedIpv4(ip);
  }
  if (family === 6) {
    return isBlockedIpv6(ip);
  }
  return 'Invalid IP address';
}

export async function validateSafeUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = (hostname, opts) => lookup(hostname, opts),
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SSRFError('Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SSRFError(`Blocked URL scheme "${parsed.protocol}" (only http/https allowed)`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new SSRFError('URL must contain a hostname');
  }

  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new SSRFError('Localhost targets are blocked');
  }

  if (isIP(hostname) !== 0) {
    const blocked = isBlockedIp(hostname);
    if (blocked) {
      throw new SSRFError(blocked);
    }
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(hostname, { all: true });
  } catch (error) {
    throw new SSRFError(
      `DNS resolution failed for "${hostname}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (records.length === 0) {
    throw new SSRFError(`No DNS records resolved for "${hostname}"`);
  }

  for (const record of records) {
    const blocked = isBlockedIp(record.address);
    if (blocked) {
      throw new SSRFError(`Resolved IP ${record.address} is blocked: ${blocked}`);
    }
  }

  return parsed;
}

export interface SafeFetchOptions {
  method?: 'HEAD' | 'GET';
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  lookupFn?: DnsLookupFn;
}

export interface SafeFetchResult {
  response: Response;
  finalUrl: string;
  redirectChain: string[];
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function safeFetchWithRedirects(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const method = options.method ?? 'HEAD';
  const timeoutMs = options.timeoutMs ?? 10000;
  const maxRedirects = options.maxRedirects ?? 3;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const lookupFn = options.lookupFn;

  let currentUrl = await validateSafeUrl(rawUrl, lookupFn);
  const redirectChain: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetchImpl(currentUrl.toString(), {
      method,
      headers: options.headers ?? {},
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});

      if (!location) {
        throw new SSRFError(`Redirect (${response.status}) missing Location header`);
      }
      if (hop >= maxRedirects) {
        throw new SSRFError(`Exceeded maximum of ${maxRedirects} redirects`);
      }

      const nextUrl = new URL(location, currentUrl);
      currentUrl = await validateSafeUrl(nextUrl.toString(), lookupFn);
      redirectChain.push(currentUrl.toString());
      continue;
    }

    return {
      response,
      finalUrl: currentUrl.toString(),
      redirectChain,
    };
  }

  throw new SSRFError(`Exceeded maximum of ${maxRedirects} redirects`);
}

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export async function validateAndResolvePinnedAddress(
  rawUrl: string,
  lookupFn: DnsLookupFn = (hostname, opts) => lookup(hostname, opts),
): Promise<{ url: URL; pinned: PinnedAddress }> {
  const url = await validateSafeUrl(rawUrl, lookupFn);
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const ipFamily = isIP(hostname);
  if (ipFamily === 4 || ipFamily === 6) {
    return {
      url,
      pinned: { address: hostname, family: ipFamily },
    };
  }

  const records = await lookupFn(hostname, { all: true });
  const first = records[0];
  if (!first || (first.family !== 4 && first.family !== 6)) {
    throw new SSRFError(`Could not resolve a valid IPv4/IPv6 address for "${hostname}"`);
  }

  return {
    url,
    pinned: { address: first.address, family: first.family },
  };
}

export interface PinnedFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  lookupFn?: DnsLookupFn;
}

export interface PinnedFetchResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  finalUrl: string;
  redirectChain: string[];
}

function singlePinnedHttpRequest(
  url: URL,
  pinned: PinnedAddress,
  options: {
    method: string;
    headers: Record<string, string>;
    timeoutMs: number;
    maxBytes: number;
  },
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    let settled = false;

    const finishError = (err: Error): void => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    const requestOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: String(port),
      path: `${url.pathname}${url.search}`,
      method: options.method,
      headers: options.headers,
      lookup: ((
        _hostname: string,
        opts: unknown,
        callback: (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void,
      ) => {
        if (opts && typeof opts === 'object' && 'all' in opts && (opts as { all?: boolean }).all) {
          callback(null, [{ address: pinned.address, family: pinned.family }]);
        } else {
          callback(null, pinned.address, pinned.family);
        }
      }) as NonNullable<http.RequestOptions['lookup']>,
    };

    const req = (url.protocol === 'https:' ? https.request : http.request)(
      requestOptions,
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > options.maxBytes) {
            req.destroy();
            res.destroy();
            finishError(
              new SSRFError(`Response body exceeds maximum allowed size of ${options.maxBytes} bytes`),
            );
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (settled) return;
          settled = true;
          const flatHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') {
              flatHeaders[k] = v;
            } else if (Array.isArray(v)) {
              flatHeaders[k] = v.join(', ');
            }
          }
          resolve({
            status: res.statusCode ?? 200,
            headers: flatHeaders,
            body: Buffer.concat(chunks),
          });
        });

        res.on('error', (err) => finishError(err));
      },
    );

    req.setTimeout(options.timeoutMs, () => {
      req.destroy();
      finishError(new SSRFError(`Request timed out after ${options.timeoutMs}ms`));
    });

    req.on('error', (err) => finishError(err));
    req.end();
  });
}

/**
 * SSRF-safe HTTP(S) fetch that pins the underlying TCP socket to the validated DNS IP
 * (preventing DNS rebinding), validates every redirect hop manually, and enforces maxBytes.
 */
export async function ssrfSafePinnedFetch(
  rawUrl: string,
  options: PinnedFetchOptions = {},
): Promise<PinnedFetchResponse> {
  const method = (options.method ?? 'GET').toUpperCase();
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxRedirects = options.maxRedirects ?? 5;
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const headers = { ...(options.headers ?? {}) };
  delete headers['accept-encoding'];

  let current = await validateAndResolvePinnedAddress(rawUrl, options.lookupFn);
  const redirectChain: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await singlePinnedHttpRequest(current.url, current.pinned, {
      method,
      headers,
      timeoutMs,
      maxBytes,
    });

    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers.location;
      if (!location) {
        throw new SSRFError(`Redirect (${res.status}) missing Location header`);
      }
      if (hop >= maxRedirects) {
        throw new SSRFError(`Exceeded maximum of ${maxRedirects} redirects`);
      }

      const nextUrl = new URL(location, current.url);
      current = await validateAndResolvePinnedAddress(nextUrl.toString(), options.lookupFn);
      redirectChain.push(current.url.toString());
      continue;
    }

    return {
      status: res.status,
      headers: res.headers,
      body: res.body,
      finalUrl: current.url.toString(),
      redirectChain,
    };
  }

  throw new SSRFError(`Exceeded maximum of ${maxRedirects} redirects`);
}
