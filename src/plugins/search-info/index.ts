import { AIError } from '../../core/ai.js';
import type { CommandHandler, Plugin } from '../../core/types.js';
import {
  SearchConfigError,
  buildResearchPrompt,
  convertCurrency,
  convertTimezoneTime,
  fetchGoogleNewsRss,
  formatInTimezone,
  resolveTimezone,
  scanUrlReputation,
  searchMapsLocations,
  searchWeb,
  searchWikipedia,
  type WebSearchResultItem,
} from './services.js';

const inFlightResearchUsers = new Set<string>();

const kursCommand: CommandHandler = {
  name: 'kurs',
  aliases: ['currency', 'fx'],
  description: 'Convert currency using Frankfurter v2 (e.g. !kurs 100 USD IDR)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    const args = ctx.command.args;
    let amount = 1;
    let from: string | undefined;
    let to: string | undefined;

    if (args.length === 2) {
      [from, to] = args;
    } else if (args.length >= 3) {
      amount = Number(args[0]?.replace(',', '.'));
      from = args[1];
      to = args[2];
    } else {
      await ctx.reply(`Usage: ${ctx.command.prefix}kurs [amount] <FROM> <TO> (e.g. !kurs 100 USD IDR)`);
      return;
    }

    if (!from || !to) {
      await ctx.reply(`Usage: ${ctx.command.prefix}kurs [amount] <FROM> <TO>`);
      return;
    }

    try {
      const res = await convertCurrency(amount, from, to);
      const fmtAmount = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 4 }).format(res.amount);
      const fmtConverted = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 4 }).format(
        res.converted,
      );
      await ctx.reply(
        `*Kurs: ${res.from} -> ${res.to}*\n- ${fmtAmount} ${res.from} = *${fmtConverted} ${res.to}*\n- Rate: 1 ${res.from} = ${res.rate} ${res.to}\n- Date: ${res.date} (Frankfurter)`,
      );
    } catch (error) {
      await ctx.reply(`Currency error: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const tzCommand: CommandHandler = {
  name: 'tz',
  aliases: ['time', 'jam'],
  description: 'Check world timezones or convert time (!tz convert 09:00 WIB JST)',
  permission: 'public',
  cooldownMs: 1000,
  async execute(ctx) {
    const args = ctx.command.args;
    const now = new Date();

    if (args.length === 0) {
      const defaults = [
        ['WIB', 'Asia/Jakarta'],
        ['WITA', 'Asia/Makassar'],
        ['WIT', 'Asia/Jayapura'],
        ['UTC', 'UTC'],
      ] as const;
      const lines = [
        '*World Clock*',
        ...defaults.map(([label, zone]) => `- ${label}: ${formatInTimezone(now, zone)}`),
      ];
      await ctx.reply(lines.join('\n'));
      return;
    }

    try {
      if (args[0]?.toLowerCase() === 'convert') {
        const [, hhmm, fromZone, toZone] = args;
        if (!hhmm || !fromZone || !toZone) {
          await ctx.reply(`Usage: ${ctx.command.prefix}tz convert <HH:MM> <FROM> <TO>`);
          return;
        }
        const conv = convertTimezoneTime(hhmm, fromZone, toZone, now);
        const dayNote =
          conv.dayDiff === 1 ? ' (+1 hari)' : conv.dayDiff === -1 ? ' (-1 hari)' : '';
        await ctx.reply(
          `*Timezone Convert*\n- ${conv.fromFormatted} (${conv.fromZone}) = *${conv.toFormatted}${dayNote}* (${conv.toZone})`,
        );
        return;
      }

      const query = args.join(' ');
      const tz = resolveTimezone(query);
      await ctx.reply(`*Time in ${tz}*\n- ${formatInTimezone(now, tz)}`);
    } catch (error) {
      await ctx.reply(`Timezone error: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const wikiCommand: CommandHandler = {
  name: 'wiki',
  aliases: ['wikipedia'],
  description: 'Search Wikipedia summary (add --en for English)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    const isEnglish = ctx.command.args.some((a) => a.toLowerCase() === '--en');
    const query = ctx.command.args
      .filter((a) => a.toLowerCase() !== '--en')
      .join(' ')
      .trim();

    if (!query) {
      await ctx.reply(`Usage: ${ctx.command.prefix}wiki <query> [--en]`);
      return;
    }

    try {
      const res = await searchWikipedia(query, { lang: isEnglish ? 'en' : 'id' });
      const summary = res.extract.length > 1500 ? `${res.extract.slice(0, 1497)}...` : res.extract;
      await ctx.reply(`*Wikipedia (${res.lang.toUpperCase()}): ${res.title}*\n\n${summary}\n\n${res.url}`);
    } catch (error) {
      await ctx.reply(`Wikipedia error: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const mapsCommand: CommandHandler = {
  name: 'maps',
  aliases: ['geo', 'lokasi'],
  description: 'Search location coordinates & map links (via Open-Meteo Geocoding)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    const query = ctx.command.rawArgs.trim();
    if (!query) {
      await ctx.reply(`Usage: ${ctx.command.prefix}maps <location>`);
      return;
    }

    try {
      const results = await searchMapsLocations(query);
      if (results.length === 0) {
        await ctx.reply(`No location found for "${query}".`);
        return;
      }

      const lines = [`*Maps Search: ${query}*`];
      results.forEach((loc, idx) => {
        const place = [loc.name, loc.region, loc.country].filter(Boolean).join(', ');
        lines.push(
          `${idx + 1}. *${place}*`,
          `   Coords: ${loc.latitude}, ${loc.longitude}${loc.timezone ? ` (${loc.timezone})` : ''}`,
          `   GMaps: ${loc.googleMapsUrl}`,
          `   OSM: ${loc.osmUrl}`,
        );
      });
      lines.push('', '_Data: Open-Meteo.com (CC BY 4.0)_');
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`Maps search failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const searchCommand: CommandHandler = {
  name: 'search',
  aliases: ['web'],
  description: 'Search the web via Tavily or SearXNG',
  permission: 'public',
  cooldownMs: 8000,
  async execute(ctx) {
    const query = ctx.command.rawArgs.trim();
    if (!query) {
      await ctx.reply(`Usage: ${ctx.command.prefix}search <query>`);
      return;
    }

    try {
      const items = await searchWeb(query);
      if (items.length === 0) {
        await ctx.reply(`No web results found for "${query}".`);
        return;
      }

      const lines = [`*Web Search: ${query}*`];
      items.forEach((item, idx) => {
        lines.push(`${idx + 1}. *${item.title}*\n   ${item.snippet}\n   ${item.url}`);
      });
      await ctx.reply(lines.join('\n\n'));
    } catch (error) {
      if (error instanceof SearchConfigError) {
        await ctx.reply(error.message);
        return;
      }
      await ctx.reply(`Web search failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const newsCommand: CommandHandler = {
  name: 'news',
  aliases: ['berita'],
  description: 'Fetch latest news headlines via Google News RSS (add --en for English)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    const isEnglish = ctx.command.args.some((a) => a.toLowerCase() === '--en');
    const topic = ctx.command.args
      .filter((a) => a.toLowerCase() !== '--en')
      .join(' ')
      .trim();

    try {
      const items = await fetchGoogleNewsRss(topic, { lang: isEnglish ? 'en' : 'id' });
      if (items.length === 0) {
        await ctx.reply(`No news found${topic ? ` for "${topic}"` : ''}.`);
        return;
      }

      const header = topic
        ? `*News (${isEnglish ? 'EN' : 'ID'}): ${topic}*`
        : `*Top Headlines (${isEnglish ? 'EN' : 'ID'})*`;
      const lines = [header];
      items.forEach((item, idx) => {
        lines.push(`${idx + 1}. *${item.title}*\n   ${item.source} • ${item.publishedAt}\n   ${item.link}`);
      });
      await ctx.reply(lines.join('\n\n'));
    } catch (error) {
      await ctx.reply(`News fetch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const researchCommand: CommandHandler = {
  name: 'research',
  description: 'AI-synthesized web research with numbered citations',
  permission: 'public',
  cooldownMs: 15000,
  async execute(ctx) {
    const question = ctx.command.rawArgs.trim();
    if (!question) {
      await ctx.reply(`Usage: ${ctx.command.prefix}research <question>`);
      return;
    }

    if (!ctx.aiRouter || !ctx.aiRouter.isEnabled()) {
      await ctx.reply('AI is disabled or not configured. Enable AI_ENABLED=true first.');
      return;
    }

    if (inFlightResearchUsers.has(ctx.message.senderId)) {
      await ctx.reply('Please wait for your previous research request to finish.');
      return;
    }

    inFlightResearchUsers.add(ctx.message.senderId);
    const startedAt = Date.now();
    try {
      if (ctx.gateway.sendTyping) {
        await ctx.gateway.sendTyping(ctx.message.chatId, true);
      }

      const webItems = await searchWeb(question);
      const sources: WebSearchResultItem[] = [...webItems];

      if (sources.length === 0) {
        await ctx.reply(`No web sources found to research "${question}".`);
        return;
      }

      const { systemPrompt, userPrompt } = buildResearchPrompt(question, sources);
      const aiRes = await ctx.aiRouter.generate({
        systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      });

      if (ctx.usageLogRepository) {
        await ctx.usageLogRepository
          .recordCommandUsage({
            userId: ctx.userId ?? null,
            commandName: 'research:ai',
            pluginName: 'search-info',
            chatId: ctx.message.chatId,
            isGroup: ctx.message.isGroup,
            success: true,
            durationMs: Math.max(0, Date.now() - startedAt),
            metadata: {
              provider: aiRes.provider,
              model: aiRes.model,
              sourceCount: sources.length,
            },
          })
          .catch(() => {});
      }

      const sourceList = sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}`).join('\n');
      await ctx.reply(
        `${aiRes.text}\n\n*Sources*\n${sourceList}\n\n_[${aiRes.provider}/${aiRes.model}]_`,
      );
    } catch (error) {
      if (error instanceof SearchConfigError) {
        await ctx.reply(error.message);
        return;
      }
      if (error instanceof AIError) {
        await ctx.reply(`Research AI failed (${error.code}): ${error.message}`);
        return;
      }
      await ctx.reply(`Research failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      inFlightResearchUsers.delete(ctx.message.senderId);
      if (ctx.gateway.sendTyping) {
        await ctx.gateway.sendTyping(ctx.message.chatId, false);
      }
    }
  },
};

const scanUrlCommand: CommandHandler = {
  name: 'scanurl',
  aliases: ['urlcheck', 'reputation'],
  description: 'Inspect URL safety (heuristics, SSRF/redirects, optional URLhaus & VirusTotal)',
  permission: 'public',
  cooldownMs: 8000,
  async execute(ctx) {
    const rawUrl = ctx.command.args[0];
    if (!rawUrl) {
      await ctx.reply(`Usage: ${ctx.command.prefix}scanurl <https://example.com>`);
      return;
    }

    try {
      const report = await scanUrlReputation(rawUrl);
      const lines = [
        `*URL Reputation Scan*`,
        `- URL: ${report.url}`,
        `- Risk Assessment: *${report.riskLabel}*`,
        `- Heuristics: ${report.heuristics.flags.length > 0 ? report.heuristics.flags.join('; ') : 'no suspicious patterns'}`,
        report.ssrfBlockedReason
          ? `- Redirect/SSRF Check: ⛔ ${report.ssrfBlockedReason}`
          : `- Redirect/SSRF Check: HTTP ${report.httpStatus ?? '?'} (${report.redirectChain.length} redirects${report.finalUrl ? ` -> ${report.finalUrl}` : ''})`,
        report.urlhaus?.configured
          ? `- URLhaus: ${report.urlhaus.listed ? `⚠️ LISTED (${report.urlhaus.threat ?? 'malware'})` : `clean (${report.urlhaus.status ?? 'ok'})`}`
          : `- URLhaus: not configured (set URLHAUS_AUTH_KEY)`,
        report.virustotal?.configured
          ? report.virustotal.found
            ? `- VirusTotal: ${report.virustotal.malicious} malicious / ${report.virustotal.suspicious} suspicious / ${report.virustotal.harmless} harmless`
            : `- VirusTotal: not found in VT database`
          : `- VirusTotal: not configured (set VT_API_KEY)`,
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(`URL scan failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

export const searchInfoPlugin: Plugin = {
  name: 'search-info',
  version: '1.0.0',
  description: 'Currency, timezone, Wikipedia, maps, web/news search, AI research, and URL reputation',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    kursCommand,
    tzCommand,
    wikiCommand,
    mapsCommand,
    searchCommand,
    newsCommand,
    researchCommand,
    scanUrlCommand,
  ],
};

export default searchInfoPlugin;
