import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';

export const USER_FILES_BASE_DIR = './data/user-files';
export const MAX_VAULT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_VAULT_FILES_PER_USER = 25;
export const MAX_VAULT_TOTAL_BYTES_PER_USER = 50 * 1024 * 1024; // 50 MB

export function sanitizeDisplayName(rawName: string | undefined, fallbackName = 'file.bin'): string {
  const base = basename((rawName ?? '').replace(/\\/g, '/')).trim();
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallbackName;
  }
  return cleaned.slice(0, 120);
}

function assertSafeSegment(segment: string, label: string): string {
  if (
    !segment ||
    segment.includes('\0') ||
    segment.includes('..') ||
    segment.includes('/') ||
    segment.includes('\\') ||
    !/^[a-zA-Z0-9._-]+$/.test(segment)
  ) {
    throw new Error(`Invalid ${label} path segment`);
  }
  return segment;
}

export function resolveSafeUserFilePath(
  baseDir: string,
  userId: string,
  storageName: string,
): string {
  const safeUser = assertSafeSegment(userId, 'userId');
  const safeFile = assertSafeSegment(storageName, 'storageName');
  const root = resolve(baseDir);
  const userRoot = resolve(root, safeUser);
  if (!userRoot.startsWith(root + sep)) {
    throw new Error('User root escapes vault base directory');
  }
  const target = resolve(userRoot, safeFile);
  if (!target.startsWith(userRoot + sep)) {
    throw new Error('Target file escapes user vault directory');
  }
  return target;
}

export async function writeUserVaultFile(
  baseDir: string,
  userId: string,
  buffer: Buffer,
): Promise<{ storageName: string; filePath: string }> {
  if (buffer.byteLength > MAX_VAULT_FILE_BYTES) {
    throw new Error('Ukuran file melebihi batas maksimal 10 MB.');
  }
  const storageName = `${randomUUID()}.bin`;
  const targetPath = resolveSafeUserFilePath(baseDir, userId, storageName);
  const userRoot = resolve(baseDir, assertSafeSegment(userId, 'userId'));
  await mkdir(userRoot, { recursive: true });
  await writeFile(targetPath, buffer);
  return { storageName, filePath: targetPath };
}

export async function readUserVaultFile(
  baseDir: string,
  userId: string,
  storageName: string,
): Promise<Buffer> {
  const targetPath = resolveSafeUserFilePath(baseDir, userId, storageName);
  const stats = await lstat(targetPath);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error('Invalid vault file type');
  }
  return readFile(targetPath);
}

export async function deleteUserVaultFile(
  baseDir: string,
  userId: string,
  storageName: string,
): Promise<void> {
  const targetPath = resolveSafeUserFilePath(baseDir, userId, storageName);
  await rm(targetPath, { force: true });
}
