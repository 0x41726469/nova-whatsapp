import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { DatabaseHealthChecker } from '../../core/repositories.js';
import type { DatabaseConnectionState } from '../../core/types.js';
import type { AppLogger } from '../../utils/logger.js';
import type { Database } from './database.types.js';

export type TypedSupabaseClient = SupabaseClient<Database>;

export interface SupabaseGatewayOptions {
  url: string;
  secretKey: string;
  logger: AppLogger;
}

export class SupabaseClientWrapper implements DatabaseHealthChecker {
  readonly client: TypedSupabaseClient;
  private readonly logger: AppLogger;
  private status: DatabaseConnectionState = 'error';

  constructor(options: SupabaseGatewayOptions) {
    this.logger = options.logger.child({ module: 'supabase-client' });
    this.client = createClient<Database>(options.url, options.secretKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }

  getStatus(): DatabaseConnectionState {
    return this.status;
  }

  async ping(): Promise<DatabaseConnectionState> {
    try {
      const { error } = await this.client
        .from('bot_config')
        .select('id', { count: 'exact', head: true })
        .limit(1);

      if (error) {
        this.status = 'error';
        this.logger.warn({ code: error.code, message: error.message }, 'Supabase health check failed');
        return this.status;
      }

      this.status = 'connected';
      return this.status;
    } catch (error) {
      this.status = 'error';
      this.logger.warn({ err: error }, 'Supabase health check threw an exception');
      return this.status;
    }
  }

  async getTableRowCounts(): Promise<Record<string, number>> {
    const tables = [
      'bot_users',
      'conversations',
      'messages',
      'usage_logs',
      'scheduled_tasks',
      'uptime_monitors',
      'sticker_packs',
    ] as const;

    const counts: Record<string, number> = {};
    await Promise.all(
      tables.map(async (table) => {
        const { count, error } = await this.client
          .from(table)
          .select('id', { count: 'exact', head: true });
        if (!error && count !== null) {
          counts[table] = count;
        }
      }),
    );
    return counts;
  }
}
