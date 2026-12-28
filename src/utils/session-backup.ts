import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { z } from 'zod';
import { assertPathInsideDir } from './media-runner.js';

export const MIN_BACKUP_PASSPHRASE_LENGTH = 16;

const envelopeSchema = z.object({
  v: z.literal(1),
  alg: z.literal('aes-256-gcm'),
  kdf: z.literal('scrypt'),
  salt: z.string().min(1),
  iv: z.string().min(1),
  tag: z.string().min(1),
  data: z.string().min(1),
});

const archiveSchema = z.object({
  format: z.literal('nova-session-v1'),
  createdAt: z.string(),
  files: z.array(
    z.object({
      relativePath: z.string().min(1),
      contentBase64: z.string(),
    }),
  ),
});

export function validateBackupPassphrase(passphrase: string | undefined): string {
  const trimmed = (passphrase ?? '').trim();
  if (trimmed.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new Error(
      `SESSION_BACKUP_KEY must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters (fail-closed).`,
    );
  }
  return trimmed;
}

async function collectSessionFiles(
  authPath: string,
): Promise<Array<{ relativePath: string; contentBase64: string }>> {
  const resolvedSource = resolve(authPath);
  if (!existsSync(resolvedSource)) {
    throw new Error(`Session path does not exist: ${authPath}`);
  }

  const rootStat = await lstat(resolvedSource);
  if (rootStat.isSymbolicLink()) {
    throw new Error('Session source cannot be a symlink.');
  }

  const collected: Array<{ relativePath: string; contentBase64: string }> = [];

  if (rootStat.isFile()) {
    const parentDir = dirname(resolvedSource);
    const baseName = basename(resolvedSource);
    const candidates = [baseName, `${baseName}-wal`, `${baseName}-shm`];

    for (const name of candidates) {
      const candidatePath = join(parentDir, name);
      if (!existsSync(candidatePath)) continue;
      const st = await lstat(candidatePath);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const buf = await readFile(candidatePath);
      collected.push({
        relativePath: name,
        contentBase64: buf.toString('base64'),
      });
    }
    return collected;
  }

  const walk = async (currentDir: string): Promise<void> => {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      const st = await lstat(fullPath);
      if (st.isSymbolicLink()) {
        throw new Error(`Symlink not allowed inside session directory: ${entry.name}`);
      }
      if (st.isDirectory()) {
        await walk(fullPath);
      } else if (st.isFile()) {
        assertPathInsideDir(fullPath, resolvedSource);
        const rel = relative(resolvedSource, fullPath).replaceAll('\\', '/');
        const buf = await readFile(fullPath);
        collected.push({
          relativePath: rel,
          contentBase64: buf.toString('base64'),
        });
      }
    }
  };

  await walk(resolvedSource);
  if (collected.length === 0) {
    throw new Error('No session files found to back up.');
  }
  return collected;
}

async function rotateBackups(backupDir: string, prefix: string, maxKeep: number): Promise<void> {
  const entries = await readdir(backupDir);
  const matching = entries.filter((name) => name.startsWith(prefix)).sort();
  while (matching.length > maxKeep) {
    const oldest = matching.shift();
    if (!oldest) break;
    const target = assertPathInsideDir(join(backupDir, oldest), backupDir);
    await unlink(target).catch(() => {});
  }
}

export async function createEncryptedSessionBackup(options: {
  authPath: string;
  backupDir: string;
  passphrase: string;
  maxKeep?: number;
}): Promise<{ filePath: string; fileName: string; sizeBytes: number; fileCount: number }> {
  const keyPhrase = validateBackupPassphrase(options.passphrase);
  const resolvedBackupDir = resolve(options.backupDir);
  await mkdir(resolvedBackupDir, { recursive: true });

  const files = await collectSessionFiles(options.authPath);
  const archivePayload = JSON.stringify({
    format: 'nova-session-v1',
    createdAt: new Date().toISOString(),
    files,
  });
  const compressed = gzipSync(Buffer.from(archivePayload, 'utf8'));

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(keyPhrase, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope = JSON.stringify({
    v: 1,
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `session-backup-${stamp}.nova.enc`;
  const filePath = assertPathInsideDir(join(resolvedBackupDir, fileName), resolvedBackupDir);
  await writeFile(filePath, envelope, 'utf8');

  const st = await stat(filePath);
  await rotateBackups(resolvedBackupDir, 'session-backup-', options.maxKeep ?? 5);

  return {
    filePath,
    fileName,
    sizeBytes: st.size,
    fileCount: files.length,
  };
}

export async function restoreEncryptedSessionBackup(options: {
  backupFile: string;
  targetDir: string;
  passphrase: string;
}): Promise<{ restoredFiles: string[] }> {
  const keyPhrase = validateBackupPassphrase(options.passphrase);
  const rawEnvelope = await readFile(resolve(options.backupFile), 'utf8');
  const parsedEnv = envelopeSchema.safeParse(JSON.parse(rawEnvelope));
  if (!parsedEnv.success) {
    throw new Error('Invalid encrypted session backup envelope.');
  }

  const salt = Buffer.from(parsedEnv.data.salt, 'base64');
  const iv = Buffer.from(parsedEnv.data.iv, 'base64');
  const tag = Buffer.from(parsedEnv.data.tag, 'base64');
  const encrypted = Buffer.from(parsedEnv.data.data, 'base64');

  if (iv.byteLength !== 12 || tag.byteLength !== 16) {
    throw new Error('Invalid AES-GCM IV or authTag length.');
  }

  const key = scryptSync(keyPhrase, salt, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);

  let compressed: Buffer;
  try {
    compressed = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  } catch {
    throw new Error('Decryption failed: wrong SESSION_BACKUP_KEY or corrupted backup file.');
  }

  const jsonStr = gunzipSync(compressed).toString('utf8');
  const parsedArchive = archiveSchema.safeParse(JSON.parse(jsonStr));
  if (!parsedArchive.success) {
    throw new Error('Invalid decrypted session archive payload.');
  }

  const resolvedTarget = resolve(options.targetDir);
  await mkdir(resolvedTarget, { recursive: true });

  const restoredFiles: string[] = [];
  for (const file of parsedArchive.data.files) {
    const safeOut = assertPathInsideDir(join(resolvedTarget, file.relativePath), resolvedTarget);
    await mkdir(dirname(safeOut), { recursive: true });
    await writeFile(safeOut, Buffer.from(file.contentBase64, 'base64'));
    restoredFiles.push(file.relativePath);
  }

  return { restoredFiles };
}

export async function createDbMetadataBackup(options: {
  backupDir: string;
  maxKeep?: number;
  data: Record<string, unknown>;
}): Promise<{ filePath: string; fileName: string; sizeBytes: number }> {
  const resolvedBackupDir = resolve(options.backupDir);
  await mkdir(resolvedBackupDir, { recursive: true });

  const payload = JSON.stringify(
    {
      format: 'nova-db-metadata-v1',
      createdAt: new Date().toISOString(),
      ...options.data,
    },
    null,
    2,
  );

  const compressed = gzipSync(Buffer.from(payload, 'utf8'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `db-backup-${stamp}.json.gz`;
  const filePath = assertPathInsideDir(join(resolvedBackupDir, fileName), resolvedBackupDir);
  await writeFile(filePath, compressed);

  const st = await stat(filePath);
  await rotateBackups(resolvedBackupDir, 'db-backup-', options.maxKeep ?? 5);

  return {
    filePath,
    fileName,
    sizeBytes: st.size,
  };
}

export async function listBackupFiles(
  backupDir: string,
): Promise<Array<{ name: string; sizeBytes: number; mtimeIso: string }>> {
  const resolvedDir = resolve(backupDir);
  if (!existsSync(resolvedDir)) {
    return [];
  }
  const names = (await readdir(resolvedDir)).sort().reverse();
  const items: Array<{ name: string; sizeBytes: number; mtimeIso: string }> = [];
  for (const name of names.slice(0, 15)) {
    const st = await stat(join(resolvedDir, name));
    if (st.isFile()) {
      items.push({
        name,
        sizeBytes: st.size,
        mtimeIso: st.mtime.toISOString(),
      });
    }
  }
  return items;
}
