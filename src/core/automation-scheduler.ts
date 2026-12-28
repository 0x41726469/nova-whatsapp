import {
  extractPriceFromHtml,
  fetchMonitorUrl,
  normalizeHtmlForChangeMonitor,
  parseRssOrAtomFeed,
  type MonitorFetchFn,
} from './automation-monitors.js';
import type { ErrorNotifier } from './error-notifier.js';
import type {
  PriceMonitorRecord,
  PriceMonitorRepository,
  RssSubscriptionRecord,
  RssSubscriptionRepository,
  WebChangeMonitorRecord,
  WebChangeMonitorRepository,
} from './repositories.js';
import type { CommandLogger, MessagingGateway } from './types.js';

export type SmartEventCallback = (
  eventType: 'rss_new' | 'web_changed' | 'price_below',
  filterKey: string,
  summary: string,
) => Promise<void>;

export interface AutomationSchedulerOptions {
  rssSubscriptions: RssSubscriptionRepository;
  webChangeMonitors: WebChangeMonitorRepository;
  priceMonitors: PriceMonitorRepository;
  gateway: MessagingGateway;
  logger: CommandLogger;
  errorNotifier?: ErrorNotifier;
  pollIntervalMs?: number;
  fetchImpl?: MonitorFetchFn;
  onSmartEvent?: SmartEventCallback;
}

export class AutomationScheduler {
  private readonly rssSubscriptions: RssSubscriptionRepository;
  private readonly webChangeMonitors: WebChangeMonitorRepository;
  private readonly priceMonitors: PriceMonitorRepository;
  private readonly gateway: MessagingGateway;
  private readonly logger: CommandLogger;
  private readonly errorNotifier: ErrorNotifier | undefined;
  private readonly pollIntervalMs: number;
  private readonly fetchImpl: MonitorFetchFn | undefined;
  private readonly onSmartEvent: SmartEventCallback | undefined;

  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private isStopped = false;

  constructor(options: AutomationSchedulerOptions) {
    this.rssSubscriptions = options.rssSubscriptions;
    this.webChangeMonitors = options.webChangeMonitors;
    this.priceMonitors = options.priceMonitors;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.errorNotifier = options.errorNotifier;
    this.pollIntervalMs = options.pollIntervalMs ?? 60_000;
    this.fetchImpl = options.fetchImpl;
    this.onSmartEvent = options.onSmartEvent;
  }

  start(): void {
    this.isStopped = false;
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    this.logger.info({ pollIntervalMs: this.pollIntervalMs }, 'AutomationScheduler started');
  }

  stop(): void {
    this.isStopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.info({}, 'AutomationScheduler stopped');
  }

  async tick(now: Date = new Date()): Promise<number> {
    if (this.isStopped || this.isTicking) return 0;
    if (this.gateway.getStatus().connection !== 'open') return 0;

    this.isTicking = true;
    let checked = 0;
    const nowIso = now.toISOString();

    try {
      const dueRss = await this.rssSubscriptions.listDue(nowIso, 3);
      for (const sub of dueRss) {
        if (this.isStopped) break;
        await this.checkRssSubscription(sub, nowIso);
        checked++;
      }

      const dueWeb = await this.webChangeMonitors.listDue(nowIso, 3);
      for (const mon of dueWeb) {
        if (this.isStopped) break;
        await this.checkWebChangeMonitor(mon, nowIso);
        checked++;
      }

      const duePrice = await this.priceMonitors.listDue(nowIso, 3);
      for (const mon of duePrice) {
        if (this.isStopped) break;
        await this.checkPriceMonitor(mon, nowIso);
        checked++;
      }
    } catch (error) {
      this.logger.error({ err: error }, 'AutomationScheduler tick error');
      void this.errorNotifier?.notify('automation-scheduler', error);
    } finally {
      this.isTicking = false;
    }

    return checked;
  }

  async checkRssSubscription(sub: RssSubscriptionRecord, nowIso: string): Promise<number> {
    try {
      const res = await fetchMonitorUrl(sub.feedUrl, this.fetchImpl);
      const feed = parseRssOrAtomFeed(res.body.toString('utf8'));
      const seenSet = new Set(sub.seenGuids);
      const freshItems = feed.items.filter((item) => !seenSet.has(item.guid));
      const toSend = freshItems.slice(0, 3);

      if (toSend.length > 0) {
        const lines = [`*RSS Update: ${feed.feedTitle}* (\`${sub.shortId}\`)`, ''];
        for (const item of toSend) {
          lines.push(`- *${item.title}*${item.link ? `\n  ${item.link}` : ''}`);
        }
        if (freshItems.length > 3) {
          lines.push(`\n_...dan ${freshItems.length - 3} item lainnya._`);
        }
        await this.gateway.sendText(sub.chatId, lines.join('\n'));
        await this.onSmartEvent?.('rss_new', sub.shortId, lines.join('\n')).catch(() => {});
      }

      const mergedGuids = [
        ...freshItems.map((i) => i.guid),
        ...sub.seenGuids.filter((g) => !freshItems.some((f) => f.guid === g)),
      ].slice(0, 50);

      await this.rssSubscriptions.recordCheckSuccess(sub.id, mergedGuids, nowIso, feed.feedTitle);
      return toSend.length;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await this.rssSubscriptions.recordCheckFailure(sub.id, msg, nowIso).catch(() => {});
      this.logger.warn({ err: msg, shortId: sub.shortId }, 'RSS check failed');
      return 0;
    }
  }

  async checkWebChangeMonitor(mon: WebChangeMonitorRecord, nowIso: string): Promise<boolean> {
    try {
      const res = await fetchMonitorUrl(mon.url, this.fetchImpl);
      const snap = normalizeHtmlForChangeMonitor(res.body.toString('utf8'));
      const changed = Boolean(mon.lastHash && mon.lastHash !== snap.hash);

      await this.webChangeMonitors.recordCheckSuccess(mon.id, snap.hash, snap.snippet, nowIso);

      if (changed) {
        const msgText = [
          `*Website Berubah: ${mon.label}* (\`${mon.shortId}\`)`,
          `URL: ${mon.url}`,
          snap.snippet ? `Cuplikan terbaru:\n> ${snap.snippet}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        await this.gateway.sendText(mon.chatId, msgText);
        await this.onSmartEvent?.('web_changed', mon.shortId, msgText).catch(() => {});
      }
      return changed;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await this.webChangeMonitors.recordCheckFailure(mon.id, msg, nowIso).catch(() => {});
      this.logger.warn({ err: msg, shortId: mon.shortId }, 'Web change check failed');
      return false;
    }
  }

  async checkPriceMonitor(mon: PriceMonitorRecord, nowIso: string): Promise<boolean> {
    try {
      const res = await fetchMonitorUrl(mon.url, this.fetchImpl);
      const extracted = extractPriceFromHtml(res.body.toString('utf8'));
      if (!extracted) {
        await this.priceMonitors.recordCheckFailure(
          mon.id,
          'Harga tidak ditemukan (halaman mungkin berbasis JS/anti-bot).',
          nowIso,
        );
        return false;
      }

      const prevPrice = mon.lastPrice;
      const newPrice = extracted.price;
      const hitTarget = mon.targetPrice !== null && newPrice <= mon.targetPrice;
      const dropped = prevPrice !== null && newPrice < prevPrice;

      await this.priceMonitors.recordCheckSuccess(mon.id, newPrice, extracted.currency, nowIso);

      if (hitTarget || dropped) {
        const fmt = (val: number) =>
          `${extracted.currency} ${new Intl.NumberFormat('id-ID').format(val)}`;
        const reasons: string[] = [];
        if (dropped && prevPrice !== null) {
          reasons.push(`Turun dari ${fmt(prevPrice)} -> *${fmt(newPrice)}*`);
        } else {
          reasons.push(`Harga saat ini: *${fmt(newPrice)}*`);
        }
        if (hitTarget && mon.targetPrice !== null) {
          reasons.push(`Mencapai target <= ${fmt(mon.targetPrice)}`);
        }
        const alertText = [
          `*Price Alert: ${mon.label}* (\`${mon.shortId}\`)`,
          ...reasons,
          `URL: ${mon.url}`,
        ].join('\n');
        await this.gateway.sendText(mon.chatId, alertText);
        if (hitTarget || dropped) {
          await this.onSmartEvent?.('price_below', mon.shortId, alertText).catch(() => {});
        }
        return true;
      }
      return false;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await this.priceMonitors.recordCheckFailure(mon.id, msg, nowIso).catch(() => {});
      this.logger.warn({ err: msg, shortId: mon.shortId }, 'Price check failed');
      return false;
    }
  }
}
