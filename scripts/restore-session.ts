import { dirname, resolve } from 'node:path';
import dotenv from 'dotenv';
import { restoreEncryptedSessionBackup } from '../src/utils/session-backup.js';

dotenv.config();

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const backupFile = args.find((a) => !a.startsWith('--'));
  const confirmed = args.includes('--confirm');

  if (!backupFile || !confirmed) {
    console.error(
      'Usage: npx tsx scripts/restore-session.ts <path/to/session-backup.nova.enc> --confirm\n' +
        'WARNING: Stop the running NOVA bot before restoring session files.',
    );
    process.exit(1);
  }

  const passphrase = process.env.SESSION_BACKUP_KEY ?? '';
  const authDbPath = process.env.WA_AUTH_DB_PATH ?? './data/baileys-auth.db';
  const targetDir = dirname(resolve(authDbPath));

  const res = await restoreEncryptedSessionBackup({
    backupFile,
    targetDir,
    passphrase,
  });

  console.log(`Restored ${res.restoredFiles.length} session file(s) into ${targetDir}:`);
  for (const f of res.restoredFiles) {
    console.log(` - ${f}`);
  }
}

void main().catch((error) => {
  console.error('Restore failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
