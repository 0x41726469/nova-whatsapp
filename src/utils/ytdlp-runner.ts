import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { delimiter, dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { redactSecrets } from './log-buffer.js';
import {
  assertPathInsideDir,
  resolveMediaBinary,
  withTempDir,
} from './media-runner.js';

const execFileAsync = promisify(execFile);

export type SupportedPlatform =
  | 'tiktok'
  | 'instagram'
  | 'youtube'
  | 'pinterest'
  | 'facebook'
  | 'spotify';

export const PLATFORM_ALLOWLIST: Record<SupportedPlatform, readonly string[]> = {
  tiktok: ['tiktok.com', 'www.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com', 'm.tiktok.com'],
  instagram: ['instagram.com', 'www.instagram.com', 'm.instagram.com'],
  youtube: ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'music.youtube.com'],
  pinterest: ['pinterest.com', 'www.pinterest.com', 'id.pinterest.com', 'pin.it'],
  facebook: ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.watch', 'web.facebook.com'],
  spotify: ['open.spotify.com', 'spotify.link'],
};

export type YtDlpErrorCode =
  | 'invalid_url'
  | 'binary_missing'
  | 'login_required'
  | 'no_video_formats'
  | 'file_too_large'
  | 'geo_or_rate_limit'
  | 'timeout'
  | 'upstream';

export class YtDlpError extends Error {
  readonly code: YtDlpErrorCode;

  constructor(code: YtDlpErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'YtDlpError';
    this.code = code;
  }
}

/**
 * Strictly validates URL scheme (https only), rejects userinfo/non-standard ports,
 * and checks exact hostname against platform allowlists.
 */
export function validatePlatformUrl(
  rawUrl: string,
  expectedPlatform?: SupportedPlatform,
): { url: string; platform: SupportedPlatform } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new YtDlpError('invalid_url', 'Invalid URL format.');
  }

  if (parsed.protocol !== 'https:') {
    throw new YtDlpError('invalid_url', 'Only https:// URLs are allowed.');
  }

  if (parsed.username || parsed.password) {
    throw new YtDlpError('invalid_url', 'URLs with embedded credentials are not allowed.');
  }

  if (parsed.port && parsed.port !== '443') {
    throw new YtDlpError('invalid_url', 'Non-standard ports are not allowed.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!hostname) {
    throw new YtDlpError('invalid_url', 'URL must contain a valid hostname.');
  }

  if (expectedPlatform) {
    const allowedHosts = PLATFORM_ALLOWLIST[expectedPlatform];
    if (!allowedHosts.includes(hostname)) {
      throw new YtDlpError(
        'invalid_url',
        `URL host "${hostname}" is not in the ${expectedPlatform} allowlist.`,
      );
    }
    return { url: parsed.toString(), platform: expectedPlatform };
  }

  for (const [platform, hosts] of Object.entries(PLATFORM_ALLOWLIST) as Array<
    [SupportedPlatform, readonly string[]]
  >) {
    if (hosts.includes(hostname)) {
      return { url: parsed.toString(), platform };
    }
  }

  throw new YtDlpError(
    'invalid_url',
    `Unsupported host "${hostname}". Supported platforms: tiktok, instagram, youtube, pinterest, facebook, spotify.`,
  );
}

function findYtDlpInPath(): string | null {
  const pathEnv = process.env.PATH ?? '';
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const dir of pathEnv.split(delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    for (const ext of extensions) {
      const candidate = join(trimmed, `yt-dlp${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function resolveYtDlpBinary(envOverride = process.env.YTDLP_PATH): string {
  const override = envOverride?.trim();
  if (override) {
    if (!existsSync(override)) {
      throw new YtDlpError('binary_missing', `Configured YTDLP_PATH does not exist: ${override}`);
    }
    return override;
  }

  const fromPath = findYtDlpInPath();
  if (fromPath) {
    return fromPath;
  }

  throw new YtDlpError(
    'binary_missing',
    'yt-dlp binary not found. Install it with: winget install -e --id yt-dlp.yt-dlp (or set YTDLP_PATH in .env).',
  );
}

export class AsyncSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error(`Invalid maxConcurrent: ${maxConcurrent}`);
    }
  }

  get activeCount(): number {
    return this.active;
  }

  async withPermit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }

    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) {
        next();
      }
    }
  }
}

const defaultMaxConcurrent = Math.max(1, Math.min(5, Number(process.env.YTDLP_MAX_CONCURRENT ?? 2) || 2));
const globalYtDlpSemaphore = new AsyncSemaphore(defaultMaxConcurrent);

export function buildYtDlpBaseArgs(options: {
  maxFilesizeMb?: number;
  ffmpegDir?: string | null;
} = {}): string[] {
  const maxMb = options.maxFilesizeMb ?? 25;
  const args = [
    '--no-config',
    '--no-playlist',
    '--no-exec',
    '--restrict-filenames',
    '--socket-timeout',
    '15',
    '--retries',
    '1',
    '--max-filesize',
    `${maxMb}M`,
    '--js-runtimes',
    `node:${process.execPath}`,
  ];

  if (options.ffmpegDir) {
    args.push('--ffmpeg-location', options.ffmpegDir);
  }

  return args;
}

export function mapYtDlpError(rawMessage: string, cause?: unknown): YtDlpError {
  const lower = rawMessage.toLowerCase();

  if (lower.includes('timed out') || lower.includes('sigterm')) {
    return new YtDlpError('timeout', 'Download timed out. Please try a shorter video.', { cause });
  }
  if (
    lower.includes('login') ||
    lower.includes('sign in') ||
    lower.includes('cookies') ||
    lower.includes('private') ||
    lower.includes('age-restricted') ||
    lower.includes('authentication')
  ) {
    return new YtDlpError(
      'login_required',
      'This post is private, age-restricted, or requires login. Only public posts are supported.',
      { cause },
    );
  }
  if (
    lower.includes('no video formats found') ||
    lower.includes('there is no video') ||
    lower.includes('requested format is not available')
  ) {
    return new YtDlpError(
      'no_video_formats',
      'No downloadable public video format found (the post may be image/carousel only).',
      { cause },
    );
  }
  if (lower.includes('file is larger than max-filesize') || lower.includes('max-filesize')) {
    return new YtDlpError('file_too_large', 'Media exceeds the 25 MB size limit.', { cause });
  }
  if (lower.includes('geo') || lower.includes('429') || lower.includes('too many requests')) {
    return new YtDlpError(
      'geo_or_rate_limit',
      'Platform rate-limited or geo-blocked this request. Please try again later.',
      { cause },
    );
  }

  const snippet = redactSecrets(rawMessage.trim()).split('\n').slice(-2).join(' | ').slice(-300);
  return new YtDlpError('upstream', `Download failed: ${snippet || 'unknown error'}`, { cause });
}

const VALID_MEDIA_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4a', '.mp3', '.opus']);

const PORTRAIT_720_FORMAT =
  'bv*[width<=720][height<=1280][vcodec^=avc]+ba/bv*[width<=1280][height<=720][vcodec^=avc]+ba/bv*[width<=720][height<=1280]+ba/bv*[width<=1280][height<=720]+ba/b[width<=720][height<=1280]/b[width<=1280][height<=720]';

const PORTRAIT_540_FORMAT =
  'bv*[width<=540][height<=960][vcodec^=avc]+ba/bv*[width<=960][height<=540][vcodec^=avc]+ba/bv*[width<=540][height<=960]+ba/bv*[width<=960][height<=540]+ba/b[width<=540][height<=960]/b[width<=960][height<=540]';

function buildFormatAttempts(options: {
  platform: Exclude<SupportedPlatform, 'spotify'>;
  audioOnly?: boolean;
}): string[][] {
  if (options.audioOnly) {
    return [['-f', 'bestaudio', '-x', '--audio-format', 'm4a']];
  }

  const mp4Flags = ['--merge-output-format', 'mp4', '--remux-video', 'mp4'];

  if (options.platform === 'facebook') {
    return [
      ['-f', 'bv*[ext=mp4][vcodec^=avc]+ba[ext=m4a]/b[ext=mp4]/b', ...mp4Flags],
      ['-f', 'sd', ...mp4Flags],
      ['-f', PORTRAIT_720_FORMAT, ...mp4Flags],
      ['-f', PORTRAIT_540_FORMAT, ...mp4Flags],
    ];
  }

  if (options.platform === 'youtube') {
    return [
      ['-f', 'bv*[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[ext=mp4]/b', ...mp4Flags],
      ['-f', PORTRAIT_720_FORMAT, ...mp4Flags],
      ['-f', PORTRAIT_540_FORMAT, ...mp4Flags],
    ];
  }

  // TikTok, Instagram, Pinterest: always prefer MP4/H.264 and force MP4 container output
  return [
    ['-f', 'bv*[ext=mp4][vcodec^=avc]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b', ...mp4Flags],
    ['-f', PORTRAIT_720_FORMAT, ...mp4Flags],
    ['-f', PORTRAIT_540_FORMAT, ...mp4Flags],
  ];
}

async function clearDirFiles(dir: string): Promise<void> {
  const entries = await readdir(dir);
  await Promise.all(
    entries.map((name) => rm(join(dir, name), { recursive: true, force: true })),
  );
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: {
    shell: false;
    windowsHide: boolean;
    timeout: number;
    maxBuffer: number;
  },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExecFile: ExecFileFn = (file, args, options) =>
  execFileAsync(file, [...args], options);

function getOptionalFfmpegDir(): string | null {
  try {
    return dirname(resolveMediaBinary('ffmpeg'));
  } catch {
    return null;
  }
}

export interface YtDlpDownloadOptions {
  platform: Exclude<SupportedPlatform, 'spotify'>;
  audioOnly?: boolean;
  timeoutMs?: number;
  maxFilesizeMb?: number;
  binaryPath?: string;
  execImpl?: ExecFileFn;
  semaphore?: AsyncSemaphore;
}

export interface YtDlpDownloadResult {
  buffer: Buffer;
  fileName: string;
  ext: string;
}

export async function runYtDlpDownload(
  rawUrl: string,
  options: YtDlpDownloadOptions,
): Promise<YtDlpDownloadResult> {
  const validated = validatePlatformUrl(rawUrl, options.platform);
  const binary = options.binaryPath ?? resolveYtDlpBinary();
  const timeoutMs = options.timeoutMs ?? (Number(process.env.YTDLP_TIMEOUT_MS ?? 90_000) || 90_000);
  const maxFilesizeMb =
    options.maxFilesizeMb ?? (Number(process.env.YTDLP_MAX_FILESIZE_MB ?? 25) || 25);
  const execImpl = options.execImpl ?? defaultExecFile;
  const semaphore = options.semaphore ?? globalYtDlpSemaphore;

  return semaphore.withPermit(() =>
    withTempDir('nova-ytdlp-', async (dir) => {
      const outputTemplate = join(dir, '%(id)s.%(ext)s');
      const baseArgs = buildYtDlpBaseArgs({
        maxFilesizeMb,
        ffmpegDir: getOptionalFfmpegDir(),
      });

      const attempts = buildFormatAttempts({
        platform: options.platform,
        ...(options.audioOnly !== undefined ? { audioOnly: options.audioOnly } : {}),
      });
      const maxBytes = maxFilesizeMb * 1024 * 1024;
      let lastError: YtDlpError | null = null;

      for (let idx = 0; idx < attempts.length; idx++) {
        if (idx > 0) {
          await clearDirFiles(dir);
        }

        const formatArgs = attempts[idx]!;
        const args = [...baseArgs, ...formatArgs, '-o', outputTemplate, validated.url];

        let execResult: { stdout: string; stderr: string } = { stdout: '', stderr: '' };
        try {
          execResult = await execImpl(binary, args, {
            shell: false,
            windowsHide: true,
            timeout: timeoutMs,
            maxBuffer: 8 * 1024 * 1024,
          });
        } catch (error) {
          const err = error as Error & { killed?: boolean; signal?: string; stderr?: string; stdout?: string };
          const combined =
            err.killed || err.signal === 'SIGTERM'
              ? `timed out after ${timeoutMs}ms`
              : [err.stderr ?? '', err.stdout ?? '', err.message].filter(Boolean).join('\n');
          const mapped = mapYtDlpError(combined, error);
          if (
            (mapped.code === 'file_too_large' || mapped.code === 'no_video_formats') &&
            idx < attempts.length - 1
          ) {
            lastError = mapped;
            continue;
          }
          throw mapped;
        }

        const files = await readdir(dir);
        const candidates = files.filter(
          (f) =>
            !f.endsWith('.part') &&
            !f.endsWith('.ytdl') &&
            !f.endsWith('.json') &&
            VALID_MEDIA_EXTS.has(extname(f).toLowerCase()),
        );
        const outputFile = candidates[0];
        if (!outputFile) {
          const combinedOutput = [execResult?.stderr ?? '', execResult?.stdout ?? '']
            .filter(Boolean)
            .join('\n');
          const lowerOutput = combinedOutput.toLowerCase();
          const mapped = mapYtDlpError(combinedOutput);

          if (mapped.code === 'file_too_large') {
            lastError = mapped;
            if (idx < attempts.length - 1) {
              continue;
            }
            throw mapped;
          }

          if (
            mapped.code === 'login_required' ||
            mapped.code === 'geo_or_rate_limit' ||
            mapped.code === 'timeout'
          ) {
            throw mapped;
          }

          if (mapped.code === 'no_video_formats') {
            if (idx < attempts.length - 1) {
              lastError = mapped;
              continue;
            }
            throw mapped;
          }

          if (lowerOutput.includes('cannot parse') || lowerOutput.includes('skipping')) {
            const snippet = redactSecrets(combinedOutput).trim().slice(-300);
            throw new YtDlpError('upstream', `Download failed: ${snippet}`);
          }

          const tail = redactSecrets(combinedOutput).trim().slice(-300);
          throw new YtDlpError(
            'upstream',
            tail
              ? `yt-dlp completed without output file: ${tail}`
              : 'yt-dlp completed but produced no output file.',
          );
        }

        const safeOutputPath = assertPathInsideDir(join(dir, outputFile), dir);
        const info = await stat(safeOutputPath);
        if (info.size > maxBytes) {
          lastError = new YtDlpError(
            'file_too_large',
            `Downloaded file exceeds ${maxFilesizeMb} MB limit.`,
          );
          if (idx < attempts.length - 1) {
            continue;
          }
          throw lastError;
        }

        const buffer = await readFile(safeOutputPath);
        return {
          buffer,
          fileName: outputFile,
          ext: extname(outputFile).replace(/^\./, '').toLowerCase() || 'mp4',
        };
      }

      throw lastError ?? new YtDlpError('upstream', 'yt-dlp completed but produced no output file.');
    }),
  );
}

const ytDlpMetadataSchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  uploader: z.string().optional(),
  channel: z.string().optional(),
  duration: z.number().optional(),
  view_count: z.number().optional(),
  upload_date: z.string().optional(),
  thumbnail: z.string().optional(),
  webpage_url: z.string().optional(),
});

export type YtDlpMetadata = z.infer<typeof ytDlpMetadataSchema>;

export async function runYtDlpMetadata(
  rawUrl: string,
  options: {
    platform?: SupportedPlatform;
    timeoutMs?: number;
    binaryPath?: string;
    execImpl?: ExecFileFn;
    semaphore?: AsyncSemaphore;
  } = {},
): Promise<YtDlpMetadata> {
  const validated = validatePlatformUrl(rawUrl, options.platform);
  const binary = options.binaryPath ?? resolveYtDlpBinary();
  const timeoutMs = options.timeoutMs ?? 45_000;
  const execImpl = options.execImpl ?? defaultExecFile;
  const semaphore = options.semaphore ?? globalYtDlpSemaphore;

  return semaphore.withPermit(async () => {
    const baseArgs = buildYtDlpBaseArgs({ ffmpegDir: getOptionalFfmpegDir() });
    const args = ['--dump-single-json', '--no-download', ...baseArgs, validated.url];

    let stdout: string;
    try {
      const res = await execImpl(binary, args, {
        shell: false,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
      });
      stdout = res.stdout;
    } catch (error) {
      const err = error as Error & { killed?: boolean; signal?: string; stderr?: string };
      const combined = err.killed || err.signal === 'SIGTERM'
        ? `timed out after ${timeoutMs}ms`
        : err.stderr || err.message;
      throw mapYtDlpError(combined, error);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(stdout);
    } catch (error) {
      throw new YtDlpError('upstream', 'yt-dlp returned invalid metadata JSON.', { cause: error });
    }

    const parsed = ytDlpMetadataSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new YtDlpError('upstream', 'yt-dlp metadata failed schema validation.');
    }

    return parsed.data;
  });
}
