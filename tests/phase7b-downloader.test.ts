import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import {
  detectDownloaderPlatform,
  fetchSpotifyOEmbed,
} from '../src/plugins/downloader/index.js';
import type { DnsLookupFn } from '../src/utils/ssrf-guard.js';
import {
  AsyncSemaphore,
  YtDlpError,
  buildYtDlpBaseArgs,
  mapYtDlpError,
  resolveYtDlpBinary,
  runYtDlpDownload,
  validatePlatformUrl,
  type ExecFileFn,
} from '../src/utils/ytdlp-runner.js';

describe('Phase 7B — Platform URL Allowlist Validation', () => {
  it('accepts valid HTTPS URLs for all supported platforms', () => {
    assert.equal(validatePlatformUrl('https://vm.tiktok.com/ZM123/', 'tiktok').platform, 'tiktok');
    assert.equal(validatePlatformUrl('https://www.instagram.com/reel/abc/', 'instagram').platform, 'instagram');
    assert.equal(validatePlatformUrl('https://youtu.be/dQw4w9WgXcQ', 'youtube').platform, 'youtube');
    assert.equal(validatePlatformUrl('https://pin.it/12345', 'pinterest').platform, 'pinterest');
    assert.equal(validatePlatformUrl('https://fb.watch/abc123/', 'facebook').platform, 'facebook');
    assert.equal(
      validatePlatformUrl('https://open.spotify.com/track/123', 'spotify').platform,
      'spotify',
    );
    assert.equal(validatePlatformUrl('https://spotify.link/abc', 'spotify').platform, 'spotify');
  });

  it('rejects host spoofing, non-https schemes, userinfo, and non-standard ports', () => {
    const invalidUrls = [
      'https://tiktok.com.evil.com/video',
      'http://127.0.0.1/video',
      'http://www.tiktok.com/@user/video/1',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://user:pass@www.youtube.com/watch?v=1',
      'https://www.youtube.com:8443/watch?v=1',
    ];

    for (const url of invalidUrls) {
      assert.throws(() => validatePlatformUrl(url), YtDlpError, `Expected reject: ${url}`);
    }
  });
});

describe('Phase 7B — yt-dlp Hardening, Semaphore, Cleanup, & Error Mapping', () => {
  it('builds hardened args without any --cookies flags', () => {
    const args = buildYtDlpBaseArgs({ maxFilesizeMb: 25, ffmpegDir: 'C:\\ffmpeg' });
    assert.ok(args.includes('--no-config'));
    assert.ok(args.includes('--no-playlist'));
    assert.ok(args.includes('--no-exec'));
    assert.ok(args.includes('--restrict-filenames'));
    assert.ok(args.includes('--js-runtimes'));
    assert.ok(args.includes('--max-filesize'));
    assert.ok(args.includes('25M'));
    assert.ok(args.includes('--ffmpeg-location'));
    assert.equal(
      args.some((a) => a.startsWith('--cookies')),
      false,
    );
  });

  it('enforces global concurrency semaphore limit', async () => {
    const sem = new AsyncSemaphore(2);
    let maxObserved = 0;

    await Promise.all(
      Array.from({ length: 5 }, () =>
        sem.withPermit(async () => {
          maxObserved = Math.max(maxObserved, sem.activeCount);
          await new Promise((r) => setTimeout(r, 20));
        }),
      ),
    );

    assert.equal(maxObserved, 2);
    assert.equal(sem.activeCount, 0);
  });

  it('cleans up temp directory on both download success and failure', async () => {
    let tempDirSuccess = '';
    const mockSuccessExec: ExecFileFn = async (_file, args) => {
      const outIdx = args.indexOf('-o');
      const template = args[outIdx + 1]!;
      tempDirSuccess = dirname(template);
      assert.equal(existsSync(tempDirSuccess), true);
      await writeFile(join(tempDirSuccess, 'abc123.mp4'), Buffer.from('fake-mp4-data'));
      return { stdout: '', stderr: '' };
    };

    const res = await runYtDlpDownload('https://youtu.be/abc123', {
      platform: 'youtube',
      binaryPath: process.execPath,
      execImpl: mockSuccessExec,
    });
    assert.equal(res.ext, 'mp4');
    assert.equal(res.buffer.toString(), 'fake-mp4-data');
    assert.equal(existsSync(tempDirSuccess), false);

    let tempDirFail = '';
    const mockFailExec: ExecFileFn = async (_file, args) => {
      const outIdx = args.indexOf('-o');
      tempDirFail = dirname(args[outIdx + 1]!);
      assert.equal(existsSync(tempDirFail), true);
      throw new Error('Private video. Sign in if you have been granted access.');
    };

    await assert.rejects(
      () =>
        runYtDlpDownload('https://youtu.be/private1', {
          platform: 'youtube',
          binaryPath: process.execPath,
          execImpl: mockFailExec,
        }),
      (err: unknown) => err instanceof YtDlpError && err.code === 'login_required',
    );
    assert.equal(existsSync(tempDirFail), false);
  });

  it('maps yt-dlp errors and missing binary cleanly', () => {
    assert.throws(
      () => resolveYtDlpBinary('D:\\nonexistent\\yt-dlp-missing.exe'),
      (err: unknown) => err instanceof YtDlpError && err.code === 'binary_missing',
    );

    assert.equal(mapYtDlpError('File is larger than max-filesize (25M)').code, 'file_too_large');
    assert.equal(mapYtDlpError('ERROR: No video formats found!').code, 'no_video_formats');
    assert.equal(mapYtDlpError('Sign in to confirm your age / cookies').code, 'login_required');
    assert.equal(mapYtDlpError('HTTP Error 429: Too Many Requests').code, 'geo_or_rate_limit');
    assert.equal(mapYtDlpError('timed out after 90000ms').code, 'timeout');
  });
});

describe('Phase 7B — !spotify oEmbed & !dl Auto-Router', () => {
  const publicDns: DnsLookupFn = async () => [{ address: '35.186.224.24', family: 4 }];

  it('fetches Spotify oEmbed metadata and thumbnail safely', async () => {
    const info = await fetchSpotifyOEmbed('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', {
      lookupFn: publicDns,
      fetchImpl: async (url) => {
        if (String(url).includes('/oembed')) {
          return new Response(
            JSON.stringify({
              title: 'Never Gonna Give You Up',
              type: 'rich',
              provider_name: 'Spotify',
              thumbnail_url: 'https://i.scdn.co/image/ab67616d0000b273',
            }),
            { status: 200 },
          );
        }
        return new Response(Buffer.from('fake-cover-jpg'), {
          status: 200,
          headers: { 'content-length': '14' },
        });
      },
    });

    assert.equal(info.title, 'Never Gonna Give You Up');
    assert.equal(info.providerName, 'Spotify');
    assert.equal(info.thumbnailBuffer?.toString(), 'fake-cover-jpg');
  });

  it('handles Spotify 404, invalid schema, and rejects non-Spotify domains', async () => {
    await assert.rejects(
      () =>
        fetchSpotifyOEmbed('https://open.spotify.com/track/missing', {
          lookupFn: publicDns,
          fetchImpl: async () => new Response('Not Found', { status: 404 }),
        }),
      /404/,
    );

    await assert.rejects(
      () =>
        fetchSpotifyOEmbed('https://open.spotify.com/track/bad', {
          lookupFn: publicDns,
          fetchImpl: async () => new Response(JSON.stringify({ bad: true }), { status: 200 }),
        }),
      /invalid oEmbed/i,
    );

    await assert.rejects(
      () => fetchSpotifyOEmbed('https://evil.com/track/1', { lookupFn: publicDns }),
      YtDlpError,
    );
  });

  it('routes !dl URLs to matching platforms and rejects unknown domains', () => {
    assert.equal(detectDownloaderPlatform('https://www.tiktok.com/@a/video/1'), 'tiktok');
    assert.equal(detectDownloaderPlatform('https://www.instagram.com/p/abc/'), 'instagram');
    assert.equal(detectDownloaderPlatform('https://youtube.com/shorts/xyz'), 'youtube');
    assert.equal(detectDownloaderPlatform('https://id.pinterest.com/pin/123/'), 'pinterest');
    assert.equal(detectDownloaderPlatform('https://www.facebook.com/reel/123'), 'facebook');
    assert.equal(detectDownloaderPlatform('https://open.spotify.com/album/123'), 'spotify');

    assert.throws(() => detectDownloaderPlatform('https://example.com/video.mp4'), YtDlpError);
  });

  it('retries Facebook with -f sd when exit 0 reports max-filesize, and maps exhaustive failure to file_too_large', async () => {
    const validated = validatePlatformUrl('https://www.facebook.com/share/v/1KWtD9ANEm/', 'facebook');
    assert.equal(validated.platform, 'facebook');

    const { writeFile } = await import('node:fs/promises');
    const seenArgs: string[][] = [];

    // Case 1: attempt 1 hits max-filesize with exit 0 -> retries with -f sd -> succeeds
    const okResult = await runYtDlpDownload('https://www.facebook.com/share/v/1KWtD9ANEm/', {
      platform: 'facebook',
      binaryPath: 'yt-dlp',
      execImpl: async (_file, args) => {
        seenArgs.push([...args]);
        if (seenArgs.length === 1) {
          return {
            stdout: '[download] File is larger than max-filesize (27251034 bytes > 26214400 bytes). Aborting.',
            stderr: '',
          };
        }
        const outIdx = args.indexOf('-o');
        const target = args[outIdx + 1]!.replace('%(id)s.%(ext)s', 'fb123.mp4');
        await writeFile(target, Buffer.from('sd-mp4-data'));
        return { stdout: '', stderr: '' };
      },
    });
    assert.equal(okResult.fileName, 'fb123.mp4');
    assert.equal(seenArgs.length, 2);
    assert.ok(seenArgs[1]!.includes('sd'));

    // Case 2: all attempts hit max-filesize with exit 0 -> throws YtDlpError('file_too_large')
    await assert.rejects(
      () =>
        runYtDlpDownload('https://www.facebook.com/share/v/1KWtD9ANEm/', {
          platform: 'facebook',
          binaryPath: 'yt-dlp',
          execImpl: async () => ({
            stdout: '[download] File is larger than max-filesize (27251034 bytes > 26214400 bytes). Aborting.',
            stderr: '',
          }),
        }),
      (err: unknown) => err instanceof YtDlpError && err.code === 'file_too_large',
    );

    // Case 3: exit 0 without file and another stderr reason preserves snippet
    await assert.rejects(
      () =>
        runYtDlpDownload('https://www.facebook.com/share/v/1KWtD9ANEm/', {
          platform: 'facebook',
          binaryPath: 'yt-dlp',
          execImpl: async () => ({
            stdout: '',
            stderr: 'WARNING: [facebook] Cannot parse webpage data for share link',
          }),
        }),
      (err: unknown) => err instanceof YtDlpError && /Cannot parse webpage data/i.test(err.message),
    );
  });

  it('forces MP4 merge and remux flags for instagram, facebook, and tiktok video downloads', async () => {
    const cases: Array<{ url: string; platform: 'instagram' | 'facebook' | 'tiktok' }> = [
      { url: 'https://www.instagram.com/reel/ABC123/', platform: 'instagram' },
      { url: 'https://www.facebook.com/share/v/1KWtD9ANEm/', platform: 'facebook' },
      { url: 'https://vt.tiktok.com/ZS12345/', platform: 'tiktok' },
    ];

    for (const c of cases) {
      const seenArgs: string[][] = [];
      await assert.rejects(
        () =>
          runYtDlpDownload(c.url, {
            platform: c.platform,
            binaryPath: 'yt-dlp',
            execImpl: async (_file, args) => {
              seenArgs.push([...args]);
              return {
                stdout: '[download] File is larger than max-filesize (27251034 bytes > 26214400 bytes). Aborting.',
                stderr: '',
              };
            },
          }),
      );
      assert.ok(seenArgs.length >= 3, `${c.platform} should have fallback attempts`);
      for (const args of seenArgs) {
        const mergeIdx = args.indexOf('--merge-output-format');
        const remuxIdx = args.indexOf('--remux-video');
        assert.ok(mergeIdx >= 0 && args[mergeIdx + 1] === 'mp4', `${c.platform} missing --merge-output-format mp4`);
        assert.ok(remuxIdx >= 0 && args[remuxIdx + 1] === 'mp4', `${c.platform} missing --remux-video mp4`);
      }
    }
  });
});
