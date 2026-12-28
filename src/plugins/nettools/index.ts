import {
  resolve4,
  resolve6,
  resolveCname,
  resolveMx,
  resolveNs,
  resolveSoa,
  resolveTxt,
} from 'node:dns/promises';
import { isIP } from 'node:net';
import { z } from 'zod';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import { runMonitorCheckAndPersist } from '../../core/uptime-scheduler.js';
import {
  SSRFError,
  isBlockedIp,
  safeFetchWithRedirects,
  validateSafeUrl,
  type DnsLookupFn,
} from '../../utils/ssrf-guard.js';
import {
  checkSslCertificate,
  checkTcpPorts,
  lookupAsnInfo,
  lookupWhoisRdap,
  parsePortList,
  runNetworkTraceroute,
  sanitizeHttpHeaders,
} from './diagnostics.js';

const inFlightNetUsers = new Set<string>();

async function runWithNetGuard(
  ctx: CommandContext,
  fn: () => Promise<void>,
): Promise<void> {
  if (inFlightNetUsers.has(ctx.message.senderId)) {
    await ctx.reply('Please wait for your previous network diagnostic to finish.');
    return;
  }
  inFlightNetUsers.add(ctx.message.senderId);
  try {
    await fn();
  } finally {
    inFlightNetUsers.delete(ctx.message.senderId);
  }
}

export interface SubnetInfo {
  cidr: string;
  network: string;
  broadcast: string;
  subnetMask: string;
  wildcardMask: string;
  totalIps: number;
  usableHosts: number;
  firstUsable: string;
  lastUsable: string;
  classification: string;
}

function intToIpv4(num: number): string {
  return [
    (num >>> 24) & 0xff,
    (num >>> 16) & 0xff,
    (num >>> 8) & 0xff,
    num & 0xff,
  ].join('.');
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p));
  return (((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0);
}

function classifyIpv4(ip: string): string {
  const blocked = isBlockedIp(ip);
  if (!blocked) return 'Public';
  if (blocked.includes('RFC1918')) return 'Private (RFC1918)';
  if (blocked.includes('Loopback')) return 'Loopback';
  if (blocked.includes('Carrier-grade NAT')) return 'CGNAT (RFC6598)';
  if (blocked.includes('Link-local')) return 'Link-Local';
  if (blocked.includes('Multicast')) return 'Multicast';
  return 'Reserved/Unspecified';
}

export function calculateIpv4Subnet(rawCidr: string): SubnetInfo {
  const trimmed = rawCidr.trim();
  const parts = trimmed.split('/');
  if (parts.length !== 2) {
    throw new Error('CIDR must be in format <ipv4>/<prefix>, e.g. 192.168.1.0/24');
  }

  const [ipStr, prefixStr] = parts;
  if (!ipStr || isIP(ipStr) !== 4) {
    throw new Error(`Invalid IPv4 address "${ipStr ?? ''}"`);
  }
  if (!prefixStr || !/^\d+$/.test(prefixStr)) {
    throw new Error(`Invalid CIDR prefix "${prefixStr ?? ''}"`);
  }
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error('CIDR prefix must be between 0 and 32');
  }

  const ipInt = ipv4ToInt(ipStr);
  const maskInt = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const wildcardInt = (~maskInt) >>> 0;
  const networkInt = (ipInt & maskInt) >>> 0;
  const broadcastInt = (networkInt | wildcardInt) >>> 0;
  const totalIps = 2 ** (32 - prefix);

  let usableHosts: number;
  let firstUsableInt: number;
  let lastUsableInt: number;

  if (prefix === 32) {
    usableHosts = 1;
    firstUsableInt = networkInt;
    lastUsableInt = networkInt;
  } else if (prefix === 31) {
    usableHosts = 2;
    firstUsableInt = networkInt;
    lastUsableInt = broadcastInt;
  } else {
    usableHosts = Math.max(0, totalIps - 2);
    firstUsableInt = (networkInt + 1) >>> 0;
    lastUsableInt = (broadcastInt - 1) >>> 0;
  }

  return {
    cidr: `${intToIpv4(networkInt)}/${prefix}`,
    network: intToIpv4(networkInt),
    broadcast: intToIpv4(broadcastInt),
    subnetMask: intToIpv4(maskInt),
    wildcardMask: intToIpv4(wildcardInt),
    totalIps,
    usableHosts,
    firstUsable: intToIpv4(firstUsableInt),
    lastUsable: intToIpv4(lastUsableInt),
    classification: classifyIpv4(ipStr),
  };
}

const DOMAIN_REGEX =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

export type SupportedDnsType = 'A' | 'AAAA' | 'MX' | 'TXT' | 'CNAME' | 'NS' | 'SOA';

const SUPPORTED_DNS_TYPES = new Set<SupportedDnsType>([
  'A',
  'AAAA',
  'MX',
  'TXT',
  'CNAME',
  'NS',
  'SOA',
]);

export interface DnsResolverAdapter {
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
  resolveMx(domain: string): Promise<Array<{ exchange: string; priority: number }>>;
  resolveTxt(domain: string): Promise<string[][]>;
  resolveCname(domain: string): Promise<string[]>;
  resolveNs(domain: string): Promise<string[]>;
  resolveSoa(domain: string): Promise<{
    nsname: string;
    hostmaster: string;
    serial: number;
    refresh: number;
    retry: number;
    expire: number;
    minttl: number;
  }>;
}

const defaultDnsResolver: DnsResolverAdapter = {
  resolve4,
  resolve6,
  resolveMx,
  resolveTxt,
  resolveCname,
  resolveNs,
  resolveSoa,
};

export async function lookupDns(
  rawDomain: string,
  rawType = 'A',
  resolver: DnsResolverAdapter = defaultDnsResolver,
): Promise<{ domain: string; type: SupportedDnsType; records: string[] }> {
  const domain = rawDomain.trim().toLowerCase().replace(/\.+$/, '');
  if (!DOMAIN_REGEX.test(domain)) {
    throw new Error('Invalid domain name format');
  }

  const upperType = rawType.trim().toUpperCase() as SupportedDnsType;
  if (!SUPPORTED_DNS_TYPES.has(upperType)) {
    throw new Error(
      `Unsupported DNS record type "${rawType}". Supported: A, AAAA, MX, TXT, CNAME, NS, SOA`,
    );
  }

  let records: string[] = [];
  switch (upperType) {
    case 'A':
      records = await resolver.resolve4(domain);
      break;
    case 'AAAA':
      records = await resolver.resolve6(domain);
      break;
    case 'MX':
      records = (await resolver.resolveMx(domain))
        .sort((a, b) => a.priority - b.priority)
        .map((r) => `${r.priority} ${r.exchange}`);
      break;
    case 'TXT':
      records = (await resolver.resolveTxt(domain)).map((chunks) => chunks.join(''));
      break;
    case 'CNAME':
      records = await resolver.resolveCname(domain);
      break;
    case 'NS':
      records = await resolver.resolveNs(domain);
      break;
    case 'SOA': {
      const soa = await resolver.resolveSoa(domain);
      records = [`${soa.nsname} (${soa.hostmaster}) serial=${soa.serial}`];
      break;
    }
  }

  return { domain, type: upperType, records };
}

const ipWhoisSchema = z.object({
  success: z.boolean().optional(),
  message: z.string().optional(),
  ip: z.string().optional(),
  country: z.string().optional(),
  region: z.string().optional(),
  city: z.string().optional(),
  connection: z
    .object({
      asn: z.number().optional(),
      org: z.string().optional(),
      isp: z.string().optional(),
    })
    .optional(),
});

export interface IpLookupResult {
  ip: string;
  version: 4 | 6;
  isPublic: boolean;
  classification: string;
  country?: string;
  region?: string;
  city?: string;
  asn?: number;
  org?: string;
  isp?: string;
}

export async function lookupIpInfo(
  rawIp: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<IpLookupResult> {
  const ip = rawIp.trim();
  const family = isIP(ip);
  if (family !== 4 && family !== 6) {
    throw new Error(`Invalid IP address "${rawIp}"`);
  }

  const blockedReason = isBlockedIp(ip);
  if (blockedReason) {
    return {
      ip,
      version: family,
      isPublic: false,
      classification: blockedReason,
    };
  }

  const response = await fetchImpl(`https://ipwho.is/${encodeURIComponent(ip)}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    throw new Error(`IP lookup service failed (${response.status})`);
  }

  const parsed = ipWhoisSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new Error('Invalid IP lookup response');
  }
  if (parsed.data.success === false) {
    throw new Error(parsed.data.message ?? 'IP lookup failed');
  }

  return {
    ip,
    version: family,
    isPublic: true,
    classification: 'Public',
    ...(parsed.data.country ? { country: parsed.data.country } : {}),
    ...(parsed.data.region ? { region: parsed.data.region } : {}),
    ...(parsed.data.city ? { city: parsed.data.city } : {}),
    ...(parsed.data.connection?.asn !== undefined ? { asn: parsed.data.connection.asn } : {}),
    ...(parsed.data.connection?.org ? { org: parsed.data.connection.org } : {}),
    ...(parsed.data.connection?.isp ? { isp: parsed.data.connection.isp } : {}),
  };
}

export interface HttpCheckResult {
  finalUrl: string;
  online: boolean;
  status: number;
  statusText: string;
  latencyMs: number;
  contentType: string | null;
  redirectChain: string[];
  sanitizedHeaders: string[];
}

export async function checkHttpUrl(
  rawUrl: string,
  options: { fetchImpl?: typeof fetch; lookupFn?: DnsLookupFn; timeoutMs?: number } = {},
): Promise<HttpCheckResult> {
  const startedAt = Date.now();
  let result = await safeFetchWithRedirects(rawUrl, {
    method: 'HEAD',
    maxRedirects: 3,
    timeoutMs: options.timeoutMs ?? 10000,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.lookupFn ? { lookupFn: options.lookupFn } : {}),
  });

  if (result.response.status === 405 || result.response.status === 501) {
    await result.response.body?.cancel().catch(() => {});
    result = await safeFetchWithRedirects(result.finalUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-0' },
      maxRedirects: 3,
      timeoutMs: options.timeoutMs ?? 10000,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupFn ? { lookupFn: options.lookupFn } : {}),
    });
  }

  const contentType = result.response.headers.get('content-type');
  const rawHeaders: Record<string, string> = {};
  result.response.headers.forEach((value, key) => {
    rawHeaders[key] = value;
  });
  await result.response.body?.cancel().catch(() => {});

  return {
    finalUrl: result.finalUrl,
    online: result.response.status >= 200 && result.response.status < 500,
    status: result.response.status,
    statusText: result.response.statusText,
    latencyMs: Math.max(0, Date.now() - startedAt),
    contentType,
    redirectChain: result.redirectChain,
    sanitizedHeaders: sanitizeHttpHeaders(rawHeaders),
  };
}

const subnetCommand: CommandHandler = {
  name: 'subnet',
  description: 'Calculate IPv4 subnet details from CIDR notation',
  permission: 'public',
  cooldownMs: 1000,
  async execute(ctx) {
    const cidr = ctx.command.args[0];
    if (!cidr) {
      await ctx.reply(`Usage: ${ctx.command.prefix}subnet <ipv4/cidr> (e.g. 192.168.1.0/24)`);
      return;
    }

    try {
      const info = calculateIpv4Subnet(cidr);
      const lines = [
        `*Subnet: ${info.cidr}*`,
        `- Network: ${info.network}`,
        `- Broadcast: ${info.broadcast}`,
        `- Subnet Mask: ${info.subnetMask}`,
        `- Wildcard Mask: ${info.wildcardMask}`,
        `- Total IPs: ${info.totalIps}`,
        `- Usable Hosts: ${info.usableHosts}`,
        `- Usable Range: ${info.firstUsable} - ${info.lastUsable}`,
        `- Type: ${info.classification}`,
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`Subnet error: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const dnsCommand: CommandHandler = {
  name: 'dns',
  description: 'Resolve DNS records (A, AAAA, MX, TXT, CNAME, NS, SOA)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const [domain, recordType] = ctx.command.args;
    if (!domain) {
      await ctx.reply(`Usage: ${ctx.command.prefix}dns <domain> [type]`);
      return;
    }

    try {
      const res = await lookupDns(domain, recordType ?? 'A');
      if (res.records.length === 0) {
        await ctx.reply(`No ${res.type} records found for ${res.domain}.`);
        return;
      }
      const lines = [
        `*DNS ${res.type}: ${res.domain}*`,
        ...res.records.slice(0, 15).map((r) => `- ${r}`),
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`DNS lookup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const ipCommand: CommandHandler = {
  name: 'ip',
  description: 'Inspect IPv4/IPv6 classification and public ASN/ISP info',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const ip = ctx.command.args[0];
    if (!ip) {
      await ctx.reply(`Usage: ${ctx.command.prefix}ip <ipv4/ipv6>`);
      return;
    }

    try {
      const info = await lookupIpInfo(ip);
      const lines = [
        `*IP Info: ${info.ip}* (IPv${info.version})`,
        `- Classification: ${info.classification}`,
      ];
      if (info.isPublic) {
        if (info.country) lines.push(`- Country: ${info.country}`);
        if (info.region || info.city) {
          lines.push(`- Location: ${[info.city, info.region].filter(Boolean).join(', ')}`);
        }
        if (info.asn !== undefined) lines.push(`- ASN: AS${info.asn}`);
        if (info.isp) lines.push(`- ISP: ${info.isp}`);
        if (info.org) lines.push(`- Org: ${info.org}`);
      }
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`IP lookup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const httpCommand: CommandHandler = {
  name: 'http',
  aliases: ['headers', 'webstatus'],
  description: 'Check website status, latency, redirects, and sanitized HTTP headers (SSRF-safe)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    const url = ctx.command.args[0];
    if (!url) {
      await ctx.reply(`Usage: ${ctx.command.prefix}http <https://example.com>`);
      return;
    }

    try {
      const res = await checkHttpUrl(url);
      const lines = [
        `*HTTP / Website Status*`,
        `- Status: ${res.online ? '🟢 ONLINE' : '🔴 ERROR'} (${res.status} ${res.statusText})`.trim(),
        `- Final URL: ${res.finalUrl}`,
        `- Latency: ${res.latencyMs}ms`,
        `- Content-Type: ${res.contentType ?? 'unknown'}`,
        `- Redirects: ${res.redirectChain.length}`,
      ];
      if (res.sanitizedHeaders.length > 0) {
        lines.push('', '*Headers*', ...res.sanitizedHeaders.map((h) => `- ${h}`));
      }
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      if (error instanceof SSRFError) {
        await ctx.reply(`Blocked by SSRF guard: ${error.message}`);
        return;
      }
      await ctx.reply(`HTTP check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const whoisCommand: CommandHandler = {
  name: 'whois',
  aliases: ['rdap'],
  description: 'Lookup domain registration info via RDAP (.id via PANDI, others via rdap.org)',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    const domain = ctx.command.args[0];
    if (!domain) {
      await ctx.reply(`Usage: ${ctx.command.prefix}whois <domain>`);
      return;
    }

    try {
      const info = await lookupWhoisRdap(domain);
      const lines = [
        `*WHOIS / RDAP: ${info.domain}*`,
        `- Registrar: ${info.registrar ?? 'unknown'}`,
        `- Status: ${info.statuses.slice(0, 5).join(', ') || 'unknown'}`,
        `- Created: ${info.createdAt ?? 'unknown'}`,
        `- Updated: ${info.updatedAt ?? 'unknown'}`,
        `- Expires: ${info.expiresAt ?? 'unknown'}`,
        `- Nameservers: ${info.nameservers.slice(0, 6).join(', ') || 'none'}`,
        ...(info.dnssecSigned !== undefined
          ? [`- DNSSEC: ${info.dnssecSigned ? 'signed' : 'unsigned'}`]
          : []),
        ...(info.privacyRedacted ? ['- Privacy: Registrant details redacted by registry'] : []),
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`WHOIS lookup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const sslCommand: CommandHandler = {
  name: 'ssl',
  aliases: ['tls'],
  description: 'Inspect TLS/SSL certificate, SANs, expiry, and chain status',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    const target = ctx.command.args[0];
    if (!target) {
      await ctx.reply(`Usage: ${ctx.command.prefix}ssl <domain[:port]>`);
      return;
    }

    await runWithNetGuard(ctx, async () => {
      try {
        const cert = await checkSslCertificate(target);
        const expiryNote = cert.isExpired
          ? '🔴 EXPIRED'
          : cert.isExpiringSoon
            ? `⚠️ Expiring soon (${cert.daysRemaining}d)`
            : `${cert.daysRemaining} days left`;

        const lines = [
          `*SSL/TLS: ${cert.host}:${cert.port}*`,
          `- Subject CN: ${cert.subjectCn}`,
          `- Issuer: ${cert.issuer}`,
          `- Valid From: ${cert.validFrom}`,
          `- Valid To: ${cert.validTo} (${expiryNote})`,
          `- Protocol / Cipher: ${cert.tlsProtocol} / ${cert.cipherName}`,
          `- Chain Verified: ${cert.chainVerified ? 'yes' : `no (${cert.verificationError ?? 'untrusted'})`}`,
          `- SANs (${cert.sans.length}): ${cert.sans.join(', ') || 'none'}`,
        ];
        await ctx.reply(lines.join('\n'));
      } catch (error) {
        if (error instanceof SSRFError) {
          await ctx.reply(`Blocked by SSRF guard: ${error.message}`);
          return;
        }
        await ctx.reply(`SSL check failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const domainCommand: CommandHandler = {
  name: 'domain',
  description: 'Comprehensive domain diagnostics (DNS + RDAP + SSL summary)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    const domain = ctx.command.args[0]?.trim().toLowerCase().replace(/\.+$/, '');
    if (!domain || !DOMAIN_REGEX.test(domain)) {
      await ctx.reply(`Usage: ${ctx.command.prefix}domain <example.com>`);
      return;
    }

    await runWithNetGuard(ctx, async () => {
      const [aRes, aaaaRes, mxRes, nsRes, rdapRes, sslRes] = await Promise.allSettled([
        lookupDns(domain, 'A'),
        lookupDns(domain, 'AAAA'),
        lookupDns(domain, 'MX'),
        lookupDns(domain, 'NS'),
        lookupWhoisRdap(domain),
        checkSslCertificate(domain),
      ]);

      const lines = [`*Domain Info: ${domain}*`];
      lines.push(
        `- A: ${aRes.status === 'fulfilled' ? aRes.value.records.slice(0, 4).join(', ') || 'none' : 'none'}`,
      );
      lines.push(
        `- AAAA: ${aaaaRes.status === 'fulfilled' ? aaaaRes.value.records.slice(0, 2).join(', ') || 'none' : 'none'}`,
      );
      lines.push(
        `- MX: ${mxRes.status === 'fulfilled' ? mxRes.value.records.slice(0, 3).join(', ') || 'none' : 'none'}`,
      );
      lines.push(
        `- NS: ${nsRes.status === 'fulfilled' ? nsRes.value.records.slice(0, 4).join(', ') || 'none' : 'none'}`,
      );

      if (rdapRes.status === 'fulfilled') {
        lines.push(`- Registrar: ${rdapRes.value.registrar ?? 'unknown'}`);
        lines.push(`- Domain Expires: ${rdapRes.value.expiresAt ?? 'unknown'}`);
      } else {
        lines.push(`- RDAP: unavailable`);
      }

      if (sslRes.status === 'fulfilled') {
        lines.push(
          `- SSL: ${sslRes.value.chainVerified ? 'valid' : 'untrusted'} (${sslRes.value.daysRemaining}d left, ${sslRes.value.issuer})`,
        );
      } else {
        lines.push(`- SSL: unavailable`);
      }

      await ctx.reply(lines.join('\n'));
    });
  },
};

const asnCommand: CommandHandler = {
  name: 'asn',
  description: 'Lookup ASN holder, announced prefixes, and routing info via RIPEstat',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    const query = ctx.command.args[0];
    if (!query) {
      await ctx.reply(`Usage: ${ctx.command.prefix}asn <AS15169|15169|8.8.8.8>`);
      return;
    }

    try {
      const info = await lookupAsnInfo(query);
      const lines = [
        `*ASN Info: ${info.asn}* (${info.source})`,
        `- Holder: ${info.holder}`,
        ...(info.announced !== undefined ? [`- Announced: ${info.announced ? 'yes' : 'no'}`] : []),
        `- Announced Prefixes: ${info.prefixCount}`,
        ...(info.latestTime ? [`- Data Timestamp: ${info.latestTime}`] : []),
        ...(info.samplePrefixes.length > 0
          ? ['', '*Sample Prefixes*', ...info.samplePrefixes.map((p) => `- ${p}`)]
          : []),
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`ASN lookup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const traceCommand: CommandHandler = {
  name: 'trace',
  aliases: ['traceroute'],
  description: 'Run network traceroute to an authorized public host (max 15 hops)',
  permission: 'public',
  cooldownMs: 15000,
  async execute(ctx) {
    const target = ctx.command.args[0];
    if (!target) {
      await ctx.reply(`Usage: ${ctx.command.prefix}trace <host>`);
      return;
    }

    await runWithNetGuard(ctx, async () => {
      try {
        const res = await runNetworkTraceroute(target);
        const body = res.lines.length > 0 ? res.lines.join('\n') : '(no traceroute output)';
        await ctx.reply(`*Traceroute: ${res.host}* (${res.resolvedIp})\n\`\`\`\n${body}\n\`\`\``);
      } catch (error) {
        if (error instanceof SSRFError) {
          await ctx.reply(`Blocked by SSRF guard: ${error.message}`);
          return;
        }
        await ctx.reply(`Traceroute failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const portCommand: CommandHandler = {
  name: 'port',
  description: 'Check TCP port availability on a public host (max 5 ports, no ranges)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    const [host, portsArg] = ctx.command.args;
    if (!host || !portsArg) {
      await ctx.reply(`Usage: ${ctx.command.prefix}port <host> <p1[,p2,...]> (max 5 ports)`);
      return;
    }

    let ports: number[];
    try {
      ports = parsePortList(portsArg);
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : String(error));
      return;
    }

    await runWithNetGuard(ctx, async () => {
      try {
        const res = await checkTcpPorts(host, ports);
        const lines = [
          `*Port Check: ${res.host}* (${res.resolvedIp})`,
          ...res.results.map((r) => `- Port ${r.port}: *${r.status}* (${r.latencyMs}ms)`),
        ];
        await ctx.reply(lines.join('\n'));
      } catch (error) {
        if (error instanceof SSRFError) {
          await ctx.reply(`Blocked by SSRF guard: ${error.message}`);
          return;
        }
        await ctx.reply(`Port check failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

async function ensureCallerUserId(ctx: CommandContext): Promise<string> {
  if (ctx.userId) {
    return ctx.userId;
  }
  if (!ctx.userRepository) {
    throw new Error('User storage is unavailable.');
  }
  const user = await ctx.userRepository.upsertMinimalUser({
    phoneNumber: ctx.message.senderPhoneNumber,
    lid: ctx.message.senderLid,
    displayName: ctx.message.senderName,
    role: ctx.isOwner ? 'owner' : 'user',
  });
  if (!user) {
    throw new Error('Could not resolve user identity.');
  }
  return user.id;
}

const monitorCommand: CommandHandler = {
  name: 'monitor',
  description: 'Manage persistent website uptime & latency monitors',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.uptimeMonitorRepository) {
      await ctx.reply('Uptime monitor repository is unavailable.');
      return;
    }

    const [subRaw, arg1, arg2] = ctx.command.args;
    const sub = subRaw?.toLowerCase();

    if (!sub) {
      await ctx.reply(
        [
          '*Uptime Monitor Usage*',
          `- ${ctx.command.prefix}monitor add <https://...> [interval_min=10]`,
          `- ${ctx.command.prefix}monitor list`,
          `- ${ctx.command.prefix}monitor check <short-id>`,
          `- ${ctx.command.prefix}monitor pause <short-id>`,
          `- ${ctx.command.prefix}monitor resume <short-id>`,
          `- ${ctx.command.prefix}monitor remove <short-id>`,
        ].join('\n'),
      );
      return;
    }

    try {
      const userId = await ensureCallerUserId(ctx);
      const maxPerUser = Number(process.env.UPTIME_MAX_PER_USER ?? 5) || 5;

      if (sub === 'add') {
        if (!arg1) {
          await ctx.reply(`Usage: ${ctx.command.prefix}monitor add <https://...> [interval_min]`);
          return;
        }
        const validated = await validateSafeUrl(arg1);
        const interval = arg2 ? Number(arg2) : 10;
        if (!Number.isInteger(interval) || interval < 5 || interval > 1440) {
          await ctx.reply('Interval must be a whole number between 5 and 1440 minutes.');
          return;
        }

        const activeCount = await ctx.uptimeMonitorRepository.countActiveByUser(userId);
        if (activeCount >= maxPerUser) {
          await ctx.reply(`You have reached the limit of ${maxPerUser} active monitors.`);
          return;
        }

        const created = await ctx.uptimeMonitorRepository.createMonitor({
          userId,
          chatId: ctx.message.chatId,
          target: validated.toString(),
          intervalMinutes: interval,
        });
        await ctx.reply(
          `Monitor added! (ID: \`${created.id.slice(0, 8)}\`)\n- Target: ${created.target}\n- Interval: ${created.intervalMinutes}m`,
        );
        return;
      }

      if (sub === 'list') {
        const list = await ctx.uptimeMonitorRepository.listByUser(userId);
        if (list.length === 0) {
          await ctx.reply('You have no uptime monitors configured.');
          return;
        }
        const lines = ['*Your Uptime Monitors*'];
        for (const m of list) {
          const uptimePct =
            m.totalChecks > 0 ? Math.round((m.totalUp / m.totalChecks) * 1000) / 10 : 0;
          const badge = !m.isActive
            ? '⏸️ PAUSED'
            : m.lastStatus === 'up'
              ? '🟢 UP'
              : m.lastStatus === 'down'
                ? '🔴 DOWN'
                : '⚪ PENDING';
          lines.push(
            `- \`${m.id.slice(0, 8)}\` [${badge}] ${m.target}`,
            `  Interval: ${m.intervalMinutes}m | Latency: ${m.lastLatencyMs ?? '-'}ms (avg ${m.avgLatencyMs ?? '-'}ms) | Uptime: ${uptimePct}% (${m.totalUp}/${m.totalChecks})`,
          );
        }
        await ctx.reply(lines.join('\n'));
        return;
      }

      if (!arg1) {
        await ctx.reply(`Please provide a monitor ID: ${ctx.command.prefix}monitor ${sub} <short-id>`);
        return;
      }

      const targetMonitor = await ctx.uptimeMonitorRepository.findByIdOrPrefix(arg1);
      if (!targetMonitor || (targetMonitor.userId !== userId && !ctx.isOwner)) {
        await ctx.reply(`Monitor \`${arg1}\` not found for your account.`);
        return;
      }

      if (sub === 'check') {
        const { outcome } = await runMonitorCheckAndPersist(
          targetMonitor,
          ctx.uptimeMonitorRepository,
        );
        await ctx.reply(
          `*Monitor Check: \`${targetMonitor.id.slice(0, 8)}\`*\n- Target: ${targetMonitor.target}\n- Status: ${outcome.status.toUpperCase()} (${outcome.statusCode ?? outcome.error ?? 'error'})\n- Latency: ${outcome.latencyMs ?? '-'}ms`,
        );
        return;
      }

      if (sub === 'pause') {
        await ctx.uptimeMonitorRepository.setActive(targetMonitor.id, false);
        await ctx.reply(`Monitor \`${targetMonitor.id.slice(0, 8)}\` paused.`);
        return;
      }

      if (sub === 'resume') {
        await ctx.uptimeMonitorRepository.setActive(targetMonitor.id, true);
        await ctx.reply(`Monitor \`${targetMonitor.id.slice(0, 8)}\` resumed.`);
        return;
      }

      if (sub === 'remove' || sub === 'delete') {
        await ctx.uptimeMonitorRepository.remove(targetMonitor.id);
        await ctx.reply(`Monitor \`${targetMonitor.id.slice(0, 8)}\` removed.`);
        return;
      }

      await ctx.reply(`Unknown monitor action "${sub}". Use ${ctx.command.prefix}monitor for usage.`);
    } catch (error) {
      if (error instanceof SSRFError) {
        await ctx.reply(`Blocked by SSRF guard: ${error.message}`);
        return;
      }
      await ctx.reply(`Monitor error: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

export const nettoolsPlugin: Plugin = {
  name: 'nettools',
  version: '2.0.0',
  description:
    'Network toolkit & security diagnostics: subnet, dns, ip, http/headers, whois, ssl, domain, asn, trace, port, monitor',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    subnetCommand,
    dnsCommand,
    ipCommand,
    httpCommand,
    whoisCommand,
    sslCommand,
    domainCommand,
    asnCommand,
    traceCommand,
    portCommand,
    monitorCommand,
  ],
};

export default nettoolsPlugin;
