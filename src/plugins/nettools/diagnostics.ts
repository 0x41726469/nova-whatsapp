import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import net, { isIP } from 'node:net';
import tls from 'node:tls';
import { promisify } from 'node:util';
import { z } from 'zod';
import { BoundedCache } from '../../utils/bounded-cache.js';
import {
  SSRFError,
  isBlockedIp,
  ssrfSafePinnedFetch,
  validateAndResolvePinnedAddress,
  type DnsLookupFn,
  type PinnedFetchResponse,
} from '../../utils/ssrf-guard.js';

const execFileAsync = promisify(execFile);

const HOSTNAME_OR_IP_REGEX = /^[a-zA-Z0-9.:-]+$/;
const DOMAIN_REGEX =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

export function isNettoolsPrivateAllowed(): boolean {
  return process.env.NETTOOLS_ALLOW_PRIVATE === 'true';
}

/**
 * Validates a network target against flag injection, shell metacharacters, and SSRF blocks.
 */
export async function validateNetworkTarget(
  rawTarget: string,
  options: { allowPrivate?: boolean; lookupFn?: DnsLookupFn } = {},
): Promise<{ host: string; resolvedIp: string; family: 4 | 6 }> {
  const allowPrivate = options.allowPrivate ?? isNettoolsPrivateAllowed();
  const host = rawTarget.trim().replace(/^\[|\]$/g, '').toLowerCase();

  if (!host || host.length > 253) {
    throw new Error('Target host must be between 1 and 253 characters.');
  }
  if (host.startsWith('-')) {
    throw new Error('Invalid target host: leading "-" is not allowed.');
  }
  if (!HOSTNAME_OR_IP_REGEX.test(host)) {
    throw new Error('Invalid target host: contains unsupported characters.');
  }
  if ((host === 'localhost' || host.endsWith('.localhost')) && !allowPrivate) {
    throw new SSRFError('Localhost targets are blocked.');
  }

  const ipFamily = isIP(host);
  if (ipFamily === 4 || ipFamily === 6) {
    if (!allowPrivate) {
      const blocked = isBlockedIp(host);
      if (blocked) {
        throw new SSRFError(blocked);
      }
    }
    return { host, resolvedIp: host, family: ipFamily };
  }

  if (!DOMAIN_REGEX.test(host)) {
    throw new Error('Invalid hostname or IP address format.');
  }

  const lookupFn = options.lookupFn ?? ((h, opts) => lookup(h, opts));
  const records = await lookupFn(host, { all: true });
  if (records.length === 0) {
    throw new Error(`DNS resolution returned no addresses for "${host}".`);
  }

  if (!allowPrivate) {
    for (const rec of records) {
      const blocked = isBlockedIp(rec.address);
      if (blocked) {
        throw new SSRFError(`Resolved IP ${rec.address} is blocked: ${blocked}`);
      }
    }
  }

  const first = records[0]!;
  const family: 4 | 6 = first.family === 6 ? 6 : 4;
  return { host, resolvedIp: first.address, family };
}

const SENSITIVE_HEADER_KEYS = new Set([
  'set-cookie',
  'cookie',
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
]);

export function sanitizeHttpHeaders(headers: Record<string, string>): string[] {
  const lines: string[] = [];
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.toLowerCase();
    if (SENSITIVE_HEADER_KEYS.has(key)) {
      lines.push(`${key}: [REDACTED]`);
      continue;
    }
    const cleanVal = rawVal.replace(/[\r\n]+/g, ' ').trim();
    const truncated = cleanVal.length > 120 ? `${cleanVal.slice(0, 117)}...` : cleanVal;
    lines.push(`${key}: ${truncated}`);
    if (lines.length >= 20) {
      break;
    }
  }
  return lines;
}

const rdapSchema = z.object({
  ldhName: z.string().optional(),
  status: z.array(z.string()).optional(),
  events: z
    .array(
      z.object({
        eventAction: z.string().optional(),
        eventDate: z.string().optional(),
      }),
    )
    .optional(),
  nameservers: z
    .array(
      z.object({
        ldhName: z.string().optional(),
      }),
    )
    .optional(),
  secureDNS: z
    .object({
      delegationSigned: z.boolean().optional(),
    })
    .optional(),
  entities: z
    .array(
      z.object({
        roles: z.array(z.string()).optional(),
        vcardArray: z.array(z.unknown()).optional(),
        remarks: z
          .array(
            z.object({
              title: z.string().optional(),
              description: z.array(z.string()).optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
  notices: z
    .array(
      z.object({
        title: z.string().optional(),
        description: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

export interface WhoisRdapResult {
  domain: string;
  registrar?: string;
  statuses: string[];
  createdAt?: string;
  updatedAt?: string;
  expiresAt?: string;
  nameservers: string[];
  dnssecSigned?: boolean;
  privacyRedacted: boolean;
}

const rdapCache = new BoundedCache<string, { value: WhoisRdapResult; expiresAt: number }>(200);
const RDAP_CACHE_TTL_MS = 60 * 60 * 1000;

function extractRegistrarFromVcard(vcardArray: unknown[] | undefined): string | undefined {
  if (!Array.isArray(vcardArray) || vcardArray.length < 2 || !Array.isArray(vcardArray[1])) {
    return undefined;
  }
  for (const field of vcardArray[1] as unknown[]) {
    if (Array.isArray(field) && field[0] === 'fn' && typeof field[3] === 'string') {
      return field[3].trim();
    }
  }
  return undefined;
}

export async function lookupWhoisRdap(
  rawDomain: string,
  options: {
    pinnedFetchImpl?: (url: string, opts?: Record<string, unknown>) => Promise<PinnedFetchResponse>;
    bypassCache?: boolean;
  } = {},
): Promise<WhoisRdapResult> {
  const domain = rawDomain.trim().toLowerCase().replace(/\.+$/, '');
  if (!DOMAIN_REGEX.test(domain)) {
    throw new Error('Invalid domain name format.');
  }

  if (!options.bypassCache) {
    const cached = rdapCache.get(domain);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const endpoint = domain.endsWith('.id')
    ? `https://rdap.pandi.id/rdap/domain/${encodeURIComponent(domain)}`
    : `https://rdap.org/domain/${encodeURIComponent(domain)}`;

  const fetchFn = options.pinnedFetchImpl ?? ssrfSafePinnedFetch;
  const res = await fetchFn(endpoint, {
    method: 'GET',
    headers: { Accept: 'application/rdap+json, application/json' },
    timeoutMs: 12_000,
    maxRedirects: 5,
    maxBytes: 2 * 1024 * 1024,
  });

  if (res.status === 404) {
    throw new Error(`Domain "${domain}" not found in RDAP registry.`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`RDAP lookup failed (${res.status}).`);
  }

  const parsed = rdapSchema.safeParse(JSON.parse(res.body.toString('utf8')));
  if (!parsed.success) {
    throw new Error('Invalid RDAP response format.');
  }

  const data = parsed.data;
  const registrarEntity = data.entities?.find((e) => e.roles?.includes('registrar'));
  const registrar = extractRegistrarFromVcard(registrarEntity?.vcardArray);

  const findEvent = (action: string): string | undefined =>
    data.events?.find((ev) => ev.eventAction?.toLowerCase() === action)?.eventDate;

  const nameservers = (data.nameservers ?? [])
    .map((ns) => ns.ldhName?.toLowerCase())
    .filter((ns): ns is string => Boolean(ns));

  const combinedText = JSON.stringify({
    notices: data.notices ?? [],
    entities: data.entities ?? [],
  }).toLowerCase();
  const privacyRedacted =
    combinedText.includes('redacted') || combinedText.includes('privacy');

  const createdAt = findEvent('registration');
  const updatedAt = findEvent('last changed');
  const expiresAt = findEvent('expiration');

  const result: WhoisRdapResult = {
    domain: data.ldhName?.toLowerCase() ?? domain,
    ...(registrar ? { registrar } : {}),
    statuses: data.status ?? [],
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    nameservers,
    ...(data.secureDNS?.delegationSigned !== undefined
      ? { dnssecSigned: data.secureDNS.delegationSigned }
      : {}),
    privacyRedacted,
  };

  rdapCache.set(domain, { value: result, expiresAt: Date.now() + RDAP_CACHE_TTL_MS });
  return result;
}

export interface SslCertificateResult {
  host: string;
  port: number;
  subjectCn: string;
  issuer: string;
  sans: string[];
  validFrom: string;
  validTo: string;
  daysRemaining: number;
  isExpired: boolean;
  isExpiringSoon: boolean;
  tlsProtocol: string;
  cipherName: string;
  chainVerified: boolean;
  verificationError?: string;
}

export function parseSslCertificateSummary(
  host: string,
  port: number,
  cert: {
    subject?: { CN?: string | string[] };
    issuer?: { O?: string | string[]; CN?: string | string[] };
    subjectaltname?: string;
    valid_from?: string;
    valid_to?: string;
  },
  meta: {
    tlsProtocol: string;
    cipherName: string;
    authorized: boolean;
    authorizationError?: string;
    nowMs?: number;
  },
): SslCertificateResult {
  const validToMs = cert.valid_to ? Date.parse(cert.valid_to) : Number.NaN;
  const nowMs = meta.nowMs ?? Date.now();
  const daysRemaining = Number.isFinite(validToMs)
    ? Math.floor((validToMs - nowMs) / 86_400_000)
    : 0;

  const sans = (cert.subjectaltname ?? '')
    .split(',')
    .map((s) => s.trim().replace(/^DNS:/i, ''))
    .filter(Boolean)
    .slice(0, 10);

  const rawSubjectCn = cert.subject?.CN;
  const subjectCn = (Array.isArray(rawSubjectCn) ? rawSubjectCn[0] : rawSubjectCn) ?? host;
  const rawIssuerO = cert.issuer?.O;
  const rawIssuerCn = cert.issuer?.CN;
  const issuer =
    (Array.isArray(rawIssuerO) ? rawIssuerO[0] : rawIssuerO) ??
    (Array.isArray(rawIssuerCn) ? rawIssuerCn[0] : rawIssuerCn) ??
    'unknown';

  return {
    host,
    port,
    subjectCn,
    issuer,
    sans,
    validFrom: cert.valid_from ?? 'unknown',
    validTo: cert.valid_to ?? 'unknown',
    daysRemaining,
    isExpired: daysRemaining < 0,
    isExpiringSoon: daysRemaining >= 0 && daysRemaining < 14,
    tlsProtocol: meta.tlsProtocol,
    cipherName: meta.cipherName,
    chainVerified: meta.authorized,
    ...(meta.authorizationError ? { verificationError: meta.authorizationError } : {}),
  };
}

export async function checkSslCertificate(
  rawHostPort: string,
  options: { allowPrivate?: boolean; lookupFn?: DnsLookupFn; timeoutMs?: number } = {},
): Promise<SslCertificateResult> {
  const trimmed = rawHostPort.trim();
  const colonIdx = trimmed.lastIndexOf(':');
  let rawHost = trimmed;
  let port = 443;

  if (colonIdx > 0 && !trimmed.endsWith(']')) {
    const portPart = trimmed.slice(colonIdx + 1);
    if (/^\d+$/.test(portPart)) {
      port = Number(portPart);
      rawHost = trimmed.slice(0, colonIdx);
    }
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be between 1 and 65535.');
  }

  const target = await validateNetworkTarget(rawHost, options);
  const timeoutMs = options.timeoutMs ?? 8000;

  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = tls.connect(
      {
        host: target.resolvedIp,
        port,
        servername: isIP(target.host) === 0 ? target.host : undefined,
        rejectUnauthorized: false,
      },
      () => {
        if (settled) return;
        settled = true;
        const cert = socket.getPeerCertificate(false);
        const protocol = socket.getProtocol() ?? 'unknown';
        const cipher = socket.getCipher()?.name ?? 'unknown';
        const authorized = socket.authorized;
        const authErr = socket.authorizationError
          ? String(socket.authorizationError)
          : undefined;
        socket.end();

        if (!cert || Object.keys(cert).length === 0) {
          reject(new Error('No peer TLS certificate presented.'));
          return;
        }

        resolve(
          parseSslCertificateSummary(target.host, port, cert, {
            tlsProtocol: protocol,
            cipherName: cipher,
            authorized,
            ...(authErr ? { authorizationError: authErr } : {}),
          }),
        );
      },
    );

    socket.setTimeout(timeoutMs, () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`TLS connection timed out after ${timeoutMs}ms.`));
    });

    socket.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

const ripeNetworkInfoSchema = z.object({
  data: z.object({
    asns: z.array(z.string()).default([]),
  }),
});

const ripeAsOverviewSchema = z.object({
  data: z.object({
    resource: z.string().optional(),
    holder: z.string().nullable().optional(),
    announced: z.boolean().optional(),
    query_starttime: z.string().optional(),
  }),
});

const ripeAnnouncedPrefixesSchema = z.object({
  data: z.object({
    prefixes: z
      .array(
        z.object({
          prefix: z.string(),
        }),
      )
      .default([]),
    latest_time: z.string().optional(),
  }),
});

const rdapAutnumSchema = z.object({
  handle: z.string().optional(),
  name: z.string().optional(),
  country: z.string().optional(),
});

export interface AsnLookupResult {
  asn: string;
  holder: string;
  announced?: boolean;
  prefixCount: number;
  samplePrefixes: string[];
  latestTime?: string;
  source: 'ripestat' | 'rdap';
}

const asnCache = new BoundedCache<string, { value: AsnLookupResult; expiresAt: number }>(200);
const ASN_CACHE_TTL_MS = 30 * 60 * 1000;

export async function lookupAsnInfo(
  rawQuery: string,
  options: {
    pinnedFetchImpl?: (url: string, opts?: Record<string, unknown>) => Promise<PinnedFetchResponse>;
    bypassCache?: boolean;
  } = {},
): Promise<AsnLookupResult> {
  const input = rawQuery.trim();
  const fetchFn = options.pinnedFetchImpl ?? ssrfSafePinnedFetch;
  let asnNumber: string;

  if (isIP(input) !== 0) {
    const netRes = await fetchFn(
      `https://stat.ripe.net/data/network-info/data.json?resource=${encodeURIComponent(input)}`,
      { method: 'GET', timeoutMs: 10_000, maxBytes: 1024 * 1024 },
    );
    if (netRes.status < 200 || netRes.status >= 300) {
      throw new Error(`RIPEstat network-info lookup failed (${netRes.status}).`);
    }
    const netParsed = ripeNetworkInfoSchema.safeParse(JSON.parse(netRes.body.toString('utf8')));
    const firstAsn = netParsed.success ? netParsed.data.data.asns[0] : undefined;
    if (!firstAsn) {
      throw new Error(`No announced ASN found for IP ${input}.`);
    }
    asnNumber = firstAsn.replace(/^AS/i, '');
  } else {
    const match = /^(?:AS)?(\d{1,10})$/i.exec(input);
    if (!match) {
      throw new Error('Provide a valid ASN (e.g. AS15169 or 15169) or IP address.');
    }
    asnNumber = match[1]!;
  }

  const normalizedAsn = `AS${asnNumber}`;
  if (!options.bypassCache) {
    const cached = asnCache.get(normalizedAsn);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  try {
    const [overviewRes, prefixesRes] = await Promise.all([
      fetchFn(
        `https://stat.ripe.net/data/as-overview/data.json?resource=${encodeURIComponent(normalizedAsn)}`,
        { method: 'GET', timeoutMs: 10_000, maxBytes: 1024 * 1024 },
      ),
      fetchFn(
        `https://stat.ripe.net/data/announced-prefixes/data.json?resource=${encodeURIComponent(normalizedAsn)}`,
        { method: 'GET', timeoutMs: 10_000, maxBytes: 4 * 1024 * 1024 },
      ),
    ]);

    if (overviewRes.status < 200 || overviewRes.status >= 300) {
      throw new Error(`RIPEstat overview HTTP ${overviewRes.status}`);
    }

    const ovParsed = ripeAsOverviewSchema.safeParse(
      JSON.parse(overviewRes.body.toString('utf8')),
    );
    if (!ovParsed.success) {
      throw new Error('Invalid RIPEstat as-overview schema');
    }

    let prefixList: string[] = [];
    let latestTime = ovParsed.data.data.query_starttime;
    if (prefixesRes.status >= 200 && prefixesRes.status < 300) {
      const pfParsed = ripeAnnouncedPrefixesSchema.safeParse(
        JSON.parse(prefixesRes.body.toString('utf8')),
      );
      if (pfParsed.success) {
        prefixList = pfParsed.data.data.prefixes.map((p) => p.prefix);
        latestTime = pfParsed.data.data.latest_time ?? latestTime;
      }
    }

    const result: AsnLookupResult = {
      asn: normalizedAsn,
      holder: ovParsed.data.data.holder?.trim() || 'unknown',
      ...(ovParsed.data.data.announced !== undefined
        ? { announced: ovParsed.data.data.announced }
        : {}),
      prefixCount: prefixList.length,
      samplePrefixes: prefixList.slice(0, 10),
      ...(latestTime ? { latestTime } : {}),
      source: 'ripestat',
    };

    asnCache.set(normalizedAsn, { value: result, expiresAt: Date.now() + ASN_CACHE_TTL_MS });
    return result;
  } catch {
    // Fallback to RDAP autnum
    const rdapRes = await fetchFn(`https://rdap.org/autnum/${encodeURIComponent(asnNumber)}`, {
      method: 'GET',
      headers: { Accept: 'application/rdap+json, application/json' },
      timeoutMs: 10_000,
      maxRedirects: 5,
      maxBytes: 1024 * 1024,
    });
    if (rdapRes.status < 200 || rdapRes.status >= 300) {
      throw new Error(`ASN lookup failed for ${normalizedAsn}.`);
    }
    const rdapParsed = rdapAutnumSchema.safeParse(JSON.parse(rdapRes.body.toString('utf8')));
    if (!rdapParsed.success) {
      throw new Error(`ASN lookup failed for ${normalizedAsn}.`);
    }
    const result: AsnLookupResult = {
      asn: rdapParsed.data.handle ?? normalizedAsn,
      holder: rdapParsed.data.name ?? 'unknown',
      prefixCount: 0,
      samplePrefixes: [],
      source: 'rdap',
    };
    asnCache.set(normalizedAsn, { value: result, expiresAt: Date.now() + ASN_CACHE_TTL_MS });
    return result;
  }
}

export interface PingSummary {
  host: string;
  resolvedIp: string;
  packetLossPct: string;
  minMs?: string;
  avgMs?: string;
  maxMs?: string;
  rawSnippet: string;
}

export function buildPingArgs(host: string, platform = process.platform): {
  binary: string;
  args: string[];
} {
  if (platform === 'win32') {
    return { binary: 'ping', args: ['-n', '3', '-w', '2000', host] };
  }
  return { binary: 'ping', args: ['-c', '3', '-W', '2', host] };
}

export function parsePingOutput(stdout: string, platform = process.platform): {
  packetLossPct: string;
  minMs?: string;
  avgMs?: string;
  maxMs?: string;
} {
  if (platform === 'win32') {
    const lossMatch = /\((\d+)%\s*loss\)/i.exec(stdout);
    const rttMatch =
      /Minimum\s*=\s*(\d+)ms,\s*Maximum\s*=\s*(\d+)ms,\s*Average\s*=\s*(\d+)ms/i.exec(stdout);
    return {
      packetLossPct: lossMatch ? `${lossMatch[1]}%` : '100%',
      ...(rttMatch
        ? { minMs: `${rttMatch[1]}ms`, maxMs: `${rttMatch[2]}ms`, avgMs: `${rttMatch[3]}ms` }
        : {}),
    };
  }

  const lossMatch = /(\d+(?:\.\d+)?)%\s*packet loss/i.exec(stdout);
  const rttMatch = /=\s*([\d.]+)\/([\d.]+)\/([\d.]+)\/[\d.]+\s*ms/i.exec(stdout);
  return {
    packetLossPct: lossMatch ? `${lossMatch[1]}%` : '100%',
    ...(rttMatch
      ? { minMs: `${rttMatch[1]}ms`, avgMs: `${rttMatch[2]}ms`, maxMs: `${rttMatch[3]}ms` }
      : {}),
  };
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { shell: false; windowsHide: boolean; timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExec: ExecFileFn = (file, args, opts) => execFileAsync(file, [...args], opts);

export async function runNetworkPing(
  rawHost: string,
  options: {
    allowPrivate?: boolean;
    lookupFn?: DnsLookupFn;
    execImpl?: ExecFileFn;
    platform?: NodeJS.Platform;
  } = {},
): Promise<PingSummary> {
  const target = await validateNetworkTarget(rawHost, options);
  const platform = options.platform ?? process.platform;
  const { binary, args } = buildPingArgs(target.resolvedIp, platform);
  const execImpl = options.execImpl ?? defaultExec;

  let stdout = '';
  try {
    const res = await execImpl(binary, args, {
      shell: false,
      windowsHide: true,
      timeout: 12_000,
      maxBuffer: 1024 * 1024,
    });
    stdout = res.stdout;
  } catch (error) {
    const err = error as Error & { stdout?: string; killed?: boolean; signal?: string };
    if (err.killed || err.signal === 'SIGTERM') {
      throw new Error('Ping timed out (ICMP may be blocked by firewall).');
    }
    stdout = err.stdout ?? '';
    if (!stdout) {
      throw new Error('Host unreachable or ICMP blocked by firewall.');
    }
  }

  const parsed = parsePingOutput(stdout, platform);
  return {
    host: target.host,
    resolvedIp: target.resolvedIp,
    ...parsed,
    rawSnippet: stdout.trim().split('\n').slice(-4).join('\n'),
  };
}

export function buildTracerouteArgs(host: string, platform = process.platform): {
  binary: string;
  args: string[];
} {
  if (platform === 'win32') {
    return { binary: 'tracert', args: ['-d', '-h', '15', '-w', '1500', host] };
  }
  return { binary: 'traceroute', args: ['-n', '-m', '15', '-w', '2', host] };
}

export function parseTracerouteOutput(stdout: string, maxLines = 20): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, maxLines);
}

export async function runNetworkTraceroute(
  rawHost: string,
  options: {
    allowPrivate?: boolean;
    lookupFn?: DnsLookupFn;
    execImpl?: ExecFileFn;
    platform?: NodeJS.Platform;
  } = {},
): Promise<{ host: string; resolvedIp: string; lines: string[] }> {
  const target = await validateNetworkTarget(rawHost, options);
  const platform = options.platform ?? process.platform;
  const { binary, args } = buildTracerouteArgs(target.resolvedIp, platform);
  const execImpl = options.execImpl ?? defaultExec;

  let stdout = '';
  try {
    const res = await execImpl(binary, args, {
      shell: false,
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
    stdout = res.stdout;
  } catch (error) {
    const err = error as Error & { stdout?: string; killed?: boolean; signal?: string };
    stdout = err.stdout ?? '';
    if (!stdout && (err.killed || err.signal === 'SIGTERM')) {
      throw new Error('Traceroute timed out.');
    }
    if (!stdout) {
      throw new Error(`Traceroute failed: ${err.message}`);
    }
  }

  return {
    host: target.host,
    resolvedIp: target.resolvedIp,
    lines: parseTracerouteOutput(stdout, 20),
  };
}

export const MAX_PORTS_PER_CHECK = 5;

export function parsePortList(rawPorts: string): number[] {
  const trimmed = rawPorts.trim();
  if (!trimmed) {
    throw new Error('Specify 1 to 5 ports (e.g. 80,443,22).');
  }
  if (trimmed.includes('-')) {
    throw new Error('Port ranges are not allowed (max 5 comma-separated ports).');
  }

  const tokens = trimmed.split(',').map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0 || tokens.length > MAX_PORTS_PER_CHECK) {
    throw new Error(`Provide between 1 and ${MAX_PORTS_PER_CHECK} ports per check.`);
  }

  const uniquePorts: number[] = [];
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      throw new Error(`Invalid port "${token}".`);
    }
    const port = Number(token);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Port "${token}" must be between 1 and 65535.`);
    }
    if (!uniquePorts.includes(port)) {
      uniquePorts.push(port);
    }
  }

  return uniquePorts;
}

export interface PortCheckResult {
  port: number;
  status: 'OPEN' | 'CLOSED/FILTERED';
  latencyMs: number;
}

export async function checkTcpPorts(
  rawHost: string,
  ports: readonly number[],
  options: { allowPrivate?: boolean; lookupFn?: DnsLookupFn; timeoutMs?: number } = {},
): Promise<{ host: string; resolvedIp: string; results: PortCheckResult[] }> {
  const target = await validateNetworkTarget(rawHost, options);
  const timeoutMs = options.timeoutMs ?? 2500;

  const checkOne = (port: number): Promise<PortCheckResult> =>
    new Promise((resolve) => {
      const startedAt = Date.now();
      let settled = false;
      const socket = net.createConnection({
        host: target.resolvedIp,
        port,
      });

      const done = (status: 'OPEN' | 'CLOSED/FILTERED'): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve({
          port,
          status,
          latencyMs: Math.max(0, Date.now() - startedAt),
        });
      };

      socket.setTimeout(timeoutMs);
      socket.on('connect', () => done('OPEN'));
      socket.on('timeout', () => done('CLOSED/FILTERED'));
      socket.on('error', () => done('CLOSED/FILTERED'));
    });

  const results = await Promise.all(ports.map((p) => checkOne(p)));
  return { host: target.host, resolvedIp: target.resolvedIp, results };
}
