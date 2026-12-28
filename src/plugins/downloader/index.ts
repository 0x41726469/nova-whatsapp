import { z } from 'zod';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import { safeFetchWithRedirects, type DnsLookupFn } from '../../utils/ssrf-guard.js';
import { trackJob } from '../../utils/runtime-metrics.js';
import {
  YtDlpError,
  runYtDlpDownload,
  runYtDlpMetadata,
  validatePlatformUrl,
  type SupportedPlatform,
} from '../../utils/ytdlp-runner.js';

const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const inFlightDownloadUsers = new Set<string>();

const spotifyOEmbedSchema = z.object({
  title: z.string().min(1),
  type: z.string().optional(),
  provider_name: z.string().optional(),
  thumbnail_url: z.string().url().optional(),
});

export interface SpotifyMetadataResult {
  title: string;
  type: string;
  providerName: string;
  canonicalUrl: string;
  thumbnailBuffer?: Buffer;
}

async function fetchSafeThumbnail(
  thumbnailUrl: string,
  options: { fetchImpl?: typeof fetch; lookupFn?: DnsLookupFn } = {},
): Promise<Buffer | undefined> {
  try {
    const res = await safeFetchWithRedirects(thumbnailUrl, {
      method: 'GET',
      timeoutMs: 10000,
      maxRedirects: 3,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupFn ? { lookupFn: options.lookupFn } : {}),
    });
    if (!res.response.ok) {
      await res.response.body?.cancel().catch(() => {});
      return undefined;
    }

    const contentLength = Number(res.response.headers.get('content-length') ?? 0);
    if (contentLength > MAX_THUMBNAIL_BYTES) {
      await res.response.body?.cancel().catch(() => {});
      return undefined;
    }

    const buf = Buffer.from(await res.response.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > MAX_THUMBNAIL_BYTES) {
      return undefined;
    }
    return buf;
  } catch {
    return undefined;
  }
}

export async function fetchSpotifyOEmbed(
  rawUrl: string,
  options: { fetchImpl?: typeof fetch; lookupFn?: DnsLookupFn } = {},
): Promise<SpotifyMetadataResult> {
  const validated = validatePlatformUrl(rawUrl, 'spotify');
  const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(validated.url)}`;

  const { response } = await safeFetchWithRedirects(oembedUrl, {
    method: 'GET',
    timeoutMs: 10000,
    maxRedirects: 3,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.lookupFn ? { lookupFn: options.lookupFn } : {}),
  });

  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Spotify item not found (404). Make sure the URL is a valid public Spotify link.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Spotify oEmbed request failed (${response.status}).`);
  }

  const rawJson: unknown = await response.json();
  const parsed = spotifyOEmbedSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new Error('Spotify returned an invalid oEmbed response.');
  }

  const thumbnailBuffer = parsed.data.thumbnail_url
    ? await fetchSafeThumbnail(parsed.data.thumbnail_url, options)
    : undefined;

  return {
    title: parsed.data.title,
    type: parsed.data.type ?? 'rich',
    providerName: parsed.data.provider_name ?? 'Spotify',
    canonicalUrl: validated.url,
    ...(thumbnailBuffer ? { thumbnailBuffer } : {}),
  };
}

function formatDurationSeconds(sec: number | undefined): string {
  if (sec === undefined || !Number.isFinite(sec) || sec < 0) {
    return 'unknown';
  }
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function runWithDownloadGuard(
  ctx: CommandContext,
  fn: () => Promise<void>,
): Promise<void> {
  const sender = ctx.message.senderId;
  if (inFlightDownloadUsers.has(sender)) {
    await ctx.reply('Please wait for your previous download request to finish.');
    return;
  }

  inFlightDownloadUsers.add(sender);
  try {
    await trackJob('downloader', fn);
  } finally {
    inFlightDownloadUsers.delete(sender);
  }
}

async function handleVideoPlatformDownload(
  ctx: CommandContext,
  platform: Exclude<SupportedPlatform, 'spotify'>,
  label: string,
  rawUrl: string | undefined,
): Promise<void> {
  if (!rawUrl) {
    await ctx.reply(`Usage: ${ctx.command.prefix}${ctx.command.name} <https://...>`);
    return;
  }

  await runWithDownloadGuard(ctx, async () => {
    try {
      const downloaded = await runYtDlpDownload(rawUrl, { platform });
      const caption = `${label} (${Math.round(downloaded.buffer.byteLength / 1024)} KB)`;

      if (downloaded.ext === 'mp4' && ctx.gateway.sendVideo) {
        await ctx.gateway.sendVideo(ctx.message.chatId, downloaded.buffer, {
          caption,
          replyToMessageId: ctx.message.id,
        });
        return;
      }

      if (ctx.gateway.sendDocument) {
        await ctx.gateway.sendDocument(ctx.message.chatId, downloaded.buffer, {
          mimetype: 'application/octet-stream',
          fileName: downloaded.fileName,
          caption,
          replyToMessageId: ctx.message.id,
        });
        return;
      }

      await ctx.reply('Gateway does not support sending media.');
    } catch (error) {
      if (error instanceof YtDlpError) {
        await ctx.reply(error.message);
        return;
      }
      await ctx.reply(`Download failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

async function handleYoutubeAudioDownload(
  ctx: CommandContext,
  rawUrl: string | undefined,
): Promise<void> {
  if (!rawUrl) {
    await ctx.reply(`Usage: ${ctx.command.prefix}ytaudio <https://youtube.com/...>`);
    return;
  }

  await runWithDownloadGuard(ctx, async () => {
    try {
      const downloaded = await runYtDlpDownload(rawUrl, {
        platform: 'youtube',
        audioOnly: true,
      });

      const mimetype = downloaded.ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4';
      if (ctx.gateway.sendAudio) {
        await ctx.gateway.sendAudio(ctx.message.chatId, downloaded.buffer, {
          mimetype,
          replyToMessageId: ctx.message.id,
        });
        return;
      }
      if (ctx.gateway.sendDocument) {
        await ctx.gateway.sendDocument(ctx.message.chatId, downloaded.buffer, {
          mimetype,
          fileName: downloaded.fileName,
          replyToMessageId: ctx.message.id,
        });
      }
    } catch (error) {
      if (error instanceof YtDlpError) {
        await ctx.reply(error.message);
        return;
      }
      await ctx.reply(`Audio download failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

async function handleSpotifyCommand(
  ctx: CommandContext,
  rawUrl: string | undefined,
): Promise<void> {
  if (!rawUrl) {
    await ctx.reply(`Usage: ${ctx.command.prefix}spotify <https://open.spotify.com/...>`);
    return;
  }

  await runWithDownloadGuard(ctx, async () => {
    try {
      const info = await fetchSpotifyOEmbed(rawUrl);
      const caption = [
        `*${info.providerName} Metadata*`,
        `- Title: ${info.title}`,
        `- Type: ${info.type}`,
        `- Link: ${info.canonicalUrl}`,
      ].join('\n');

      if (info.thumbnailBuffer && ctx.gateway.sendImage) {
        await ctx.gateway.sendImage(ctx.message.chatId, info.thumbnailBuffer, {
          caption,
          replyToMessageId: ctx.message.id,
        });
        return;
      }

      await ctx.reply(caption);
    } catch (error) {
      if (error instanceof YtDlpError) {
        await ctx.reply(error.message);
        return;
      }
      await ctx.reply(`Spotify lookup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

const tiktokCommand: CommandHandler = {
  name: 'tiktok',
  aliases: ['tt'],
  description: 'Download a public TikTok video (max 25 MB)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    await handleVideoPlatformDownload(ctx, 'tiktok', 'TikTok Video', ctx.command.args[0]);
  },
};

const instagramCommand: CommandHandler = {
  name: 'ig',
  aliases: ['instagram'],
  description: 'Download a public Instagram Reel/video (max 25 MB)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    await handleVideoPlatformDownload(ctx, 'instagram', 'Instagram Video', ctx.command.args[0]);
  },
};

const youtubeCommand: CommandHandler = {
  name: 'yt',
  aliases: ['youtube'],
  description: 'Download a public YouTube video/Shorts (MP4, max 25 MB)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    await handleVideoPlatformDownload(ctx, 'youtube', 'YouTube Video', ctx.command.args[0]);
  },
};

const ytAudioCommand: CommandHandler = {
  name: 'ytaudio',
  aliases: ['ytmp3'],
  description: 'Extract audio from a public YouTube video (max 25 MB)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    await handleYoutubeAudioDownload(ctx, ctx.command.args[0]);
  },
};

const ytInfoCommand: CommandHandler = {
  name: 'ytinfo',
  description: 'Inspect metadata of a public YouTube video without downloading',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    const rawUrl = ctx.command.args[0];
    if (!rawUrl) {
      await ctx.reply(`Usage: ${ctx.command.prefix}ytinfo <https://youtube.com/...>`);
      return;
    }

    await runWithDownloadGuard(ctx, async () => {
      try {
        const meta = await runYtDlpMetadata(rawUrl, { platform: 'youtube' });
        const lines = [
          '*YouTube Video Info*',
          `- Title: ${meta.title ?? 'unknown'}`,
          `- Channel: ${meta.channel ?? meta.uploader ?? 'unknown'}`,
          `- Duration: ${formatDurationSeconds(meta.duration)}`,
          ...(meta.view_count !== undefined ? [`- Views: ${meta.view_count.toLocaleString()}`] : []),
          ...(meta.upload_date ? [`- Upload Date: ${meta.upload_date}`] : []),
          ...(meta.webpage_url ? [`- URL: ${meta.webpage_url}`] : []),
        ];
        const caption = lines.join('\n');

        const thumb = meta.thumbnail ? await fetchSafeThumbnail(meta.thumbnail) : undefined;
        if (thumb && ctx.gateway.sendImage) {
          await ctx.gateway.sendImage(ctx.message.chatId, thumb, {
            caption,
            replyToMessageId: ctx.message.id,
          });
          return;
        }
        await ctx.reply(caption);
      } catch (error) {
        if (error instanceof YtDlpError) {
          await ctx.reply(error.message);
          return;
        }
        await ctx.reply(`YouTube info failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};

const pinterestCommand: CommandHandler = {
  name: 'pin',
  aliases: ['pinterest'],
  description: 'Download a public Pinterest video Pin (max 25 MB)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    await handleVideoPlatformDownload(ctx, 'pinterest', 'Pinterest Video', ctx.command.args[0]);
  },
};

const facebookCommand: CommandHandler = {
  name: 'fb',
  aliases: ['facebook'],
  description: 'Download a public Facebook video/Reel (max 25 MB)',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    await handleVideoPlatformDownload(ctx, 'facebook', 'Facebook Video', ctx.command.args[0]);
  },
};

const spotifyCommand: CommandHandler = {
  name: 'spotify',
  aliases: ['sp'],
  description: 'Fetch public Spotify track/album/artist metadata via official oEmbed',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    await handleSpotifyCommand(ctx, ctx.command.args[0]);
  },
};

export function detectDownloaderPlatform(rawUrl: string): SupportedPlatform {
  return validatePlatformUrl(rawUrl).platform;
}

const autoDownloadCommand: CommandHandler = {
  name: 'dl',
  description: 'Auto-detect supported public social media URL and download/inspect it',
  permission: 'public',
  cooldownMs: 10000,
  async execute(ctx) {
    const rawUrl = ctx.command.args[0];
    if (!rawUrl) {
      await ctx.reply(`Usage: ${ctx.command.prefix}dl <https://...>`);
      return;
    }

    let platform: SupportedPlatform;
    try {
      platform = detectDownloaderPlatform(rawUrl);
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : String(error));
      return;
    }

    if (platform === 'spotify') {
      await handleSpotifyCommand(ctx, rawUrl);
      return;
    }

    const labels: Record<Exclude<SupportedPlatform, 'spotify'>, string> = {
      tiktok: 'TikTok Video',
      instagram: 'Instagram Video',
      youtube: 'YouTube Video',
      pinterest: 'Pinterest Video',
      facebook: 'Facebook Video',
    };
    await handleVideoPlatformDownload(ctx, platform, labels[platform], rawUrl);
  },
};

export const downloaderPlugin: Plugin = {
  name: 'downloader',
  version: '1.0.0',
  description: 'Public social media video downloaders (yt-dlp) & official Spotify metadata',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    tiktokCommand,
    instagramCommand,
    youtubeCommand,
    ytAudioCommand,
    ytInfoCommand,
    pinterestCommand,
    facebookCommand,
    spotifyCommand,
    autoDownloadCommand,
  ],
};

export default downloaderPlugin;
