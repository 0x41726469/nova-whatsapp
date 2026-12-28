import { ssrfSafePinnedFetch } from '../utils/ssrf-guard.js';
import type { ErrorNotifier } from './error-notifier.js';
import type { UptimeMonitorRecord, UptimeMonitorRepository } from './repositories.js';
import type { CommandLogger, MessagingGateway } from './types.js';

export interface MonitorProbeOutcome {
  status: 'up' | 'down';
  statusCode: number | null;
  latencyMs: number | null;
  error: string | null;
}

export type MonitorCheckFn = (targetUrl: string) => Promise<MonitorProbeOutcome>;

export async function defaultMonitorCheckFn(targetUrl: string): Promise<MonitorProbeOutcome> {
  const startedAt = Date.now();
  try {
    let res = await ssrfSafePinnedFetch(targetUrl, {
      method: 'HEAD',
      timeoutMs: 10_000,
      maxRedirects: 3,
      maxBytes: 1024 * 1024,
    });

    if (res.status === 405 || res.status === 501) {
      res = await ssrfSafePinnedFetch(res.finalUrl, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        timeoutMs: 10_000,
        maxRedirects: 3,
        maxBytes: 1024 * 1024,
      });
    }

    const latencyMs = Math.max(0, Date.now() - startedAt);
    const isUp = res.status >= 200 && res.status < 500;
    return {
      status: isUp ? 'up' : 'down',
      statusCode: res.status,
      latencyMs,
      error: isUp ? null : `HTTP ${res.status}`,
    };
  } catch (error) {
    return {
      status: 'down',
      statusCode: null,
      latencyMs: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function computeRollingStats(
  monitor: UptimeMonitorRecord,
  outcome: MonitorProbeOutcome,
): {
  avgLatencyMs: number | null;
  minLatencyMs: number | null;
  maxLatencyMs: number | null;
  totalChecks: number;
  totalUp: number;
} {
  const totalChecks = monitor.totalChecks + 1;
  const totalUp = monitor.totalUp + (outcome.status === 'up' ? 1 : 0);

  if (outcome.latencyMs === null) {
    return {
      avgLatencyMs: monitor.avgLatencyMs,
      minLatencyMs: monitor.minLatencyMs,
      maxLatencyMs: monitor.maxLatencyMs,
      totalChecks,
      totalUp,
    };
  }

  const prevAvg = monitor.avgLatencyMs;
  const avgLatencyMs =
    prevAvg === null || monitor.totalUp === 0
      ? outcome.latencyMs
      : Math.round((prevAvg * Math.max(1, totalUp - 1) + outcome.latencyMs) / Math.max(1, totalUp));
  const minLatencyMs =
    monitor.minLatencyMs === null
      ? outcome.latencyMs
      : Math.min(monitor.minLatencyMs, outcome.latencyMs);
  const maxLatencyMs =
    monitor.maxLatencyMs === null
      ? outcome.latencyMs
      : Math.max(monitor.maxLatencyMs, outcome.latencyMs);

  return {
    avgLatencyMs,
    minLatencyMs,
    maxLatencyMs,
    totalChecks,
    totalUp,
  };
}

export async function runMonitorCheckAndPersist(
  monitor: UptimeMonitorRecord,
  repository: UptimeMonitorRepository,
  checkFn: MonitorCheckFn = defaultMonitorCheckFn,
): Promise<{ outcome: MonitorProbeOutcome; transitioned: boolean }> {
  const outcome = await checkFn(monitor.target);
  const stats = computeRollingStats(monitor, outcome);

  await repository.recordCheckResult(monitor.id, {
    status: outcome.status,
    statusCode: outcome.statusCode,
    latencyMs: outcome.latencyMs,
    avgLatencyMs: stats.avgLatencyMs,
    minLatencyMs: stats.minLatencyMs,
    maxLatencyMs: stats.maxLatencyMs,
    totalChecks: stats.totalChecks,
    totalUp: stats.totalUp,
    lastError: outcome.error,
    checkedAt: new Date(),
  });

  const transitioned =
    (monitor.lastStatus === 'up' && outcome.status === 'down') ||
    (monitor.lastStatus === 'down' && outcome.status === 'up') ||
    (monitor.lastStatus === 'unknown' && outcome.status === 'down');

  return { outcome, transitioned };
}

export interface UptimeSchedulerOptions {
  repository: UptimeMonitorRepository;
  gateway: MessagingGateway;
  logger: CommandLogger;
  errorNotifier?: ErrorNotifier;
  pollIntervalMs?: number;
  batchSize?: number;
  sendDelayMs?: number;
  checkFn?: MonitorCheckFn;
  onMonitorDown?: (monitorId: string, summary: string) => Promise<void>;
}

export class UptimeScheduler {
  private readonly repository: UptimeMonitorRepository;
  private readonly gateway: MessagingGateway;
  private readonly logger: CommandLogger;
  private readonly errorNotifier: ErrorNotifier | undefined;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly sendDelayMs: number;
  private readonly checkFn: MonitorCheckFn;
  private readonly onMonitorDown: ((monitorId: string, summary: string) => Promise<void>) | undefined;

  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private isStopped = false;

  constructor(options: UptimeSchedulerOptions) {
    this.repository = options.repository;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.errorNotifier = options.errorNotifier;
    this.pollIntervalMs = options.pollIntervalMs ?? 60_000;
    this.batchSize = options.batchSize ?? 10;
    this.sendDelayMs = options.sendDelayMs ?? 350;
    this.checkFn = options.checkFn ?? defaultMonitorCheckFn;
    this.onMonitorDown = options.onMonitorDown;
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.isStopped = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.logger.info({ pollIntervalMs: this.pollIntervalMs }, 'Uptime scheduler started');
  }

  stop(): void {
    this.isStopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.info({}, 'Uptime scheduler stopped');
  }

  async tick(): Promise<number> {
    if (this.isStopped || this.isTicking) {
      return 0;
    }
    if (this.gateway.getStatus().connection !== 'open') {
      return 0;
    }

    this.isTicking = true;
    let alertsSent = 0;

    try {
      const due = await this.repository.claimDueMonitors(this.batchSize);
      for (let i = 0; i < due.length; i++) {
        if (this.isStopped) break;
        const monitor = due[i]!;

        try {
          const { outcome, transitioned } = await runMonitorCheckAndPersist(
            monitor,
            this.repository,
            this.checkFn,
          );

          if (transitioned) {
            const badge = outcome.status === 'up' ? '🟢 RECOVERED (UP)' : '🔴 DOWN';
            const detail =
              outcome.status === 'up'
                ? `HTTP ${outcome.statusCode ?? '?'} (${outcome.latencyMs ?? '?'}ms)`
                : outcome.error ?? 'Unreachable';
            const alertMsg = `*Uptime Alert*\n- Target: ${monitor.target}\n- Status: ${badge}\n- Detail: ${detail}\n- ID: \`${monitor.id.slice(0, 8)}\``;
            await this.gateway.sendText(monitor.chatId, alertMsg);
            if (outcome.status === 'down') {
              await this.onMonitorDown?.(monitor.id.slice(0, 8), alertMsg).catch(() => {});
            }
            alertsSent += 1;

            if (i < due.length - 1 && this.sendDelayMs > 0) {
              await new Promise((r) => setTimeout(r, this.sendDelayMs));
            }
          }
        } catch (error) {
          this.logger.error({ err: error, monitorId: monitor.id }, 'Failed checking uptime monitor');
        }
      }
    } catch (error) {
      this.logger.error({ err: error }, 'Uptime scheduler tick failed');
      void this.errorNotifier?.notify('uptime-scheduler', error);
    } finally {
      this.isTicking = false;
    }

    return alertsSent;
  }
}
