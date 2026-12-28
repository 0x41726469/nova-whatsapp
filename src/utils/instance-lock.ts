import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export class InstanceLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstanceLockError';
  }
}

export interface InstanceLockHandle {
  readonly lockFilePath: string;
  release(): void;
}

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // EPERM means process exists but belongs to another user/privilege level
    return code === 'EPERM';
  }
}

function readExistingLockPid(lockPath: string): number | null {
  try {
    const raw = readFileSync(lockPath, 'utf8').trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
      return Number(raw);
    }
    const parsed = JSON.parse(raw) as { pid?: unknown };
    return typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) ? parsed.pid : null;
  } catch {
    return null;
  }
}

/**
 * Acquires an exclusive single-instance PID lockfile.
 * Fails fast if another live process already holds the lock; cleans up stale locks automatically.
 */
export function acquireInstanceLock(
  lockFilePath: string,
  options: {
    pid?: number;
    isPidAliveFn?: (pid: number) => boolean;
  } = {},
): InstanceLockHandle {
  const resolvedPath = resolve(lockFilePath);
  const currentPid = options.pid ?? process.pid;
  const isPidAlive = options.isPidAliveFn ?? defaultIsPidAlive;

  mkdirSync(dirname(resolvedPath), { recursive: true });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(resolvedPath, 'wx');
      try {
        const payload = JSON.stringify({
          pid: currentPid,
          startedAt: new Date().toISOString(),
        });
        writeSync(fd, payload, null, 'utf8');
      } finally {
        closeSync(fd);
      }

      let released = false;
      return {
        lockFilePath: resolvedPath,
        release(): void {
          if (released) return;
          released = true;
          try {
            if (!existsSync(resolvedPath)) return;
            const holderPid = readExistingLockPid(resolvedPath);
            if (holderPid === null || holderPid === currentPid) {
              unlinkSync(resolvedPath);
            }
          } catch {
            // Ignore cleanup errors during shutdown
          }
        },
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        throw error;
      }

      const existingPid = readExistingLockPid(resolvedPath);
      if (existingPid !== null && existingPid !== currentPid && isPidAlive(existingPid)) {
        throw new InstanceLockError(
          `NOVA sudah berjalan (PID ${existingPid}). Jangan jalankan npm start bersamaan dengan PM2.`,
        );
      }

      // Stale or corrupt lockfile — remove and retry once
      try {
        unlinkSync(resolvedPath);
      } catch {
        // Ignore race
      }
    }
  }

  throw new InstanceLockError(`Failed to acquire instance lock at ${resolvedPath}`);
}
