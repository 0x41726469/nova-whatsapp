import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { useSqliteAuthState, type AuthenticationState } from 'baileys';

export interface WhatsAppAuthStore {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  close: () => void;
}

/**
 * Initializes local SQLite-backed Baileys auth state using Node's built-in node:sqlite driver.
 */
export async function createWhatsAppAuthStore(dbPath: string): Promise<WhatsAppAuthStore> {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  return useSqliteAuthState({
    dbPath,
    driver: 'node:sqlite',
  });
}
