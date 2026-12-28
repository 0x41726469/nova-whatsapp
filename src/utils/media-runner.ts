import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ffmpegPath as staticFfmpegPath, ffprobePath as staticFfprobePath } from 'ffmpeg-ffprobe-static';
import { z } from 'zod';

const execFileAsync = promisify(execFile);

export class MediaRunnerError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MediaRunnerError';
  }
}

function findBinaryInPath(binName: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  const extensions =
    process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const dir of pathEnv.split(delimiter)) {
    const trimmedDir = dir.trim();
    if (!trimmedDir) continue;
    for (const ext of extensions) {
      const candidate = join(trimmedDir, `${binName}${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Resolves ffmpeg or ffprobe binary path in priority order:
 * 1) explicit env override (FFMPEG_PATH / FFPROBE_PATH)
 * 2) ffmpeg-ffprobe-static package binary
 * 3) system PATH
 */
export function resolveMediaBinary(
  kind: 'ffmpeg' | 'ffprobe',
  envOverride = kind === 'ffmpeg' ? process.env.FFMPEG_PATH : process.env.FFPROBE_PATH,
): string {
  const override = envOverride?.trim();
  if (override) {
    if (!existsSync(override)) {
      throw new MediaRunnerError(`Configured ${kind.toUpperCase()}_PATH does not exist: ${override}`);
    }
    return override;
  }

  const staticPath = kind === 'ffmpeg' ? staticFfmpegPath : staticFfprobePath;
  if (staticPath && existsSync(staticPath)) {
    return staticPath;
  }

  const pathMatch = findBinaryInPath(kind);
  if (pathMatch) {
    return pathMatch;
  }

  throw new MediaRunnerError(
    `${kind} binary not found. Approve/run ffmpeg-ffprobe-static install script, install ${kind} in PATH, or set ${kind.toUpperCase()}_PATH in .env.`,
  );
}

export function isMediaBinaryAvailable(kind: 'ffmpeg' | 'ffprobe'): boolean {
  try {
    resolveMediaBinary(kind);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensures targetPath stays strictly inside baseDir (guards against path traversal).
 */
export function assertPathInsideDir(targetPath: string, baseDir: string): string {
  const resolvedBase = resolve(baseDir);
  const resolvedTarget = resolve(targetPath);
  const rel = relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new MediaRunnerError(`Path "${targetPath}" escapes temp directory "${baseDir}"`);
  }
  return resolvedTarget;
}

/**
 * Creates an isolated temporary directory in os.tmpdir() and always removes it in finally.
 */
export async function withTempDir<T>(
  prefix: string,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'nova-media-';
  const dir = await mkdtemp(join(tmpdir(), safePrefix));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface RunFfmpegOptions {
  timeoutMs?: number;
  cwd?: string;
  binaryPath?: string;
}

export async function runFfmpeg(
  args: readonly string[],
  options: RunFfmpegOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const binary = options.binaryPath ?? resolveMediaBinary('ffmpeg');
  const timeoutMs = options.timeoutMs ?? 60_000;

  try {
    const result = await execFileAsync(binary, [...args], {
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    return {
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  } catch (error) {
    const err = error as Error & { killed?: boolean; signal?: string; stderr?: string };
    if (err.killed || err.signal === 'SIGTERM') {
      throw new MediaRunnerError(`ffmpeg timed out after ${timeoutMs}ms`, { cause: error });
    }
    const detail = err.stderr?.trim().split('\n').slice(-3).join(' | ') || err.message;
    throw new MediaRunnerError(`ffmpeg failed: ${detail}`, { cause: error });
  }
}

const ffprobeStreamSchema = z.object({
  codec_type: z.string().optional(),
  codec_name: z.string().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  r_frame_rate: z.string().optional(),
  avg_frame_rate: z.string().optional(),
  sample_rate: z.string().optional(),
  channels: z.number().int().optional(),
  bit_rate: z.string().optional(),
});

const ffprobeOutputSchema = z.object({
  format: z
    .object({
      format_name: z.string().optional(),
      format_long_name: z.string().optional(),
      duration: z.string().optional(),
      size: z.string().optional(),
      bit_rate: z.string().optional(),
    })
    .optional(),
  streams: z.array(ffprobeStreamSchema).default([]),
});

export type FfprobeOutput = z.infer<typeof ffprobeOutputSchema>;

export async function runFfprobe(
  filePath: string,
  options: { timeoutMs?: number; binaryPath?: string } = {},
): Promise<FfprobeOutput> {
  const binary = options.binaryPath ?? resolveMediaBinary('ffprobe');
  const timeoutMs = options.timeoutMs ?? 30_000;

  try {
    const result = await execFileAsync(
      binary,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      {
        shell: false,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
      },
    );

    const rawJson: unknown = JSON.parse(result.stdout || '{}');
    const parsed = ffprobeOutputSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new MediaRunnerError('ffprobe returned an unexpected JSON structure');
    }
    return parsed.data;
  } catch (error) {
    if (error instanceof MediaRunnerError) {
      throw error;
    }
    const err = error as Error & { killed?: boolean; signal?: string };
    if (err.killed || err.signal === 'SIGTERM') {
      throw new MediaRunnerError(`ffprobe timed out after ${timeoutMs}ms`, { cause: error });
    }
    throw new MediaRunnerError(`ffprobe failed: ${err.message}`, { cause: error });
  }
}
