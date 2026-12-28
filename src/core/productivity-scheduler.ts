import type { ErrorNotifier } from './error-notifier.js';
import type {
  CountdownRepository,
  DailyBriefingRepository,
  ExpenseRepository,
  HabitRepository,
  PomodoroRepository,
  ScheduledTaskRepository,
  TodoRepository,
} from './repositories.js';
import type { CommandLogger, MessagingGateway } from './types.js';
import { getWibDateParts } from './wib-time.js';
import { fetchWeather } from '../plugins/utility/index.js';

export interface DailyBriefingBuilderDeps {
  todos: TodoRepository;
  scheduledTasks: ScheduledTaskRepository;
  countdowns: CountdownRepository;
  habits?: HabitRepository;
  expenses?: ExpenseRepository;
  weatherCity?: string | null;
  now?: Date;
}

const PRIORITY_WEIGHT: Record<string, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export async function buildDailyBriefingText(
  userId: string,
  deps: DailyBriefingBuilderDeps,
): Promise<string> {
  const now = deps.now ?? new Date();
  const wib = getWibDateParts(now);

  const [todos, activeReminders, countdowns] = await Promise.all([
    deps.todos.listByUser(userId, { status: 'active' }),
    deps.scheduledTasks.listActiveByUser(userId),
    deps.countdowns.listByUser(userId),
  ]);

  const todaysReminders = activeReminders.filter(
    (r) => getWibDateParts(new Date(r.runAt)).dateStr === wib.dateStr,
  );
  const sortedTodos = [...todos].sort(
    (a, b) => (PRIORITY_WEIGHT[a.priority] ?? 1) - (PRIORITY_WEIGHT[b.priority] ?? 1),
  );
  const upcomingCountdowns = countdowns
    .filter((c) => new Date(c.targetAt).getTime() > now.getTime())
    .slice(0, 3);

  const lines: string[] = [
    `*Daily Briefing — ${wib.dateStr} (${wib.timeStr} WIB)*`,
    '',
  ];

  if (deps.weatherCity) {
    try {
      const w = await fetchWeather(deps.weatherCity);
      lines.push(`*Cuaca (${w.location}):* ${w.temperatureC}°C, ${w.condition}`);
      lines.push('');
    } catch {
      lines.push(`*Cuaca (${deps.weatherCity}):* _tidak tersedia saat ini_`);
      lines.push('');
    }
  }

  lines.push(`*Reminder Hari Ini (${todaysReminders.length}):*`);
  if (todaysReminders.length === 0) {
    lines.push('- _Tidak ada reminder hari ini_');
  } else {
    for (const r of todaysReminders.slice(0, 5)) {
      const t = getWibDateParts(new Date(r.runAt)).timeStr;
      const msg = typeof r.payload.message === 'string' ? r.payload.message : 'Reminder';
      lines.push(`- [${t}] ${msg}`);
    }
  }

  lines.push('');
  lines.push(`*To-Do Aktif (${sortedTodos.length}):*`);
  if (sortedTodos.length === 0) {
    lines.push('- _Semua tugas selesai_');
  } else {
    for (const t of sortedTodos.slice(0, 5)) {
      const badge = t.priority === 'high' ? '[HIGH]' : t.priority === 'low' ? '[LOW]' : '[MED]';
      lines.push(`- ${badge} \`${t.shortId}\` ${t.title}`);
    }
  }

  lines.push('');
  lines.push(`*Countdown Terdekat (${upcomingCountdowns.length}):*`);
  if (upcomingCountdowns.length === 0) {
    lines.push('- _Tidak ada countdown aktif_');
  } else {
    for (const c of upcomingCountdowns) {
      const diffHours = Math.max(
        1,
        Math.ceil((new Date(c.targetAt).getTime() - now.getTime()) / 3_600_000),
      );
      const diffText =
        diffHours >= 24 ? `${Math.floor(diffHours / 24)}h ${diffHours % 24}j` : `${diffHours}j`;
      lines.push(`- ${c.title} (${diffText} lagi)`);
    }
  }

  if (deps.habits) {
    try {
      const [habits, logs] = await Promise.all([
        deps.habits.listByUser(userId),
        deps.habits.listLogsByUser(userId, wib.dateStr),
      ]);
      const doneToday = new Set(logs.filter((l) => l.logDate === wib.dateStr).map((l) => l.habitId));
      const pendingHabits = habits.filter((h) => !doneToday.has(h.id));
      if (pendingHabits.length > 0) {
        lines.push('');
        lines.push(`*Habit Belum Diceklis Hari Ini (${pendingHabits.length}):*`);
        for (const h of pendingHabits.slice(0, 5)) {
          lines.push(`- \`${h.shortId}\` ${h.name}`);
        }
      }
    } catch {
      // Fail-soft on optional habit summary
    }
  }

  if (deps.expenses) {
    try {
      const monthWib = wib.dateStr.slice(0, 7);
      const txs = await deps.expenses.listByUser(userId, { monthWib });
      const totalExpense = txs
        .filter((t) => t.type === 'expense')
        .reduce((acc, t) => acc + t.amountIdr, 0);
      if (totalExpense > 0) {
        lines.push('');
        lines.push(
          `*Pengeluaran Bulan Ini (${monthWib}):* Rp${totalExpense.toLocaleString('id-ID')}`,
        );
      }
    } catch {
      // Fail-soft on optional expense summary
    }
  }

  return lines.join('\n');
}

export interface ProductivitySchedulerOptions {
  countdowns: CountdownRepository;
  pomodoros: PomodoroRepository;
  dailyBriefings: DailyBriefingRepository;
  todos: TodoRepository;
  scheduledTasks: ScheduledTaskRepository;
  gateway: MessagingGateway;
  logger: CommandLogger;
  errorNotifier?: ErrorNotifier;
  pollIntervalMs?: number;
}

/**
 * Polls Pomodoro phase transitions, Countdown target reach alerts, and Daily Briefings.
 */
export class ProductivityScheduler {
  private readonly countdowns: CountdownRepository;
  private readonly pomodoros: PomodoroRepository;
  private readonly dailyBriefings: DailyBriefingRepository;
  private readonly todos: TodoRepository;
  private readonly scheduledTasks: ScheduledTaskRepository;
  private readonly gateway: MessagingGateway;
  private readonly logger: CommandLogger;
  private readonly errorNotifier: ErrorNotifier | undefined;
  private readonly pollIntervalMs: number;

  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private isStopped = false;

  constructor(options: ProductivitySchedulerOptions) {
    this.countdowns = options.countdowns;
    this.pomodoros = options.pomodoros;
    this.dailyBriefings = options.dailyBriefings;
    this.todos = options.todos;
    this.scheduledTasks = options.scheduledTasks;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.errorNotifier = options.errorNotifier;
    this.pollIntervalMs = options.pollIntervalMs ?? 15_000;
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.isStopped = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.logger.info({ pollIntervalMs: this.pollIntervalMs }, 'Productivity scheduler started');
  }

  stop(): void {
    this.isStopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.info({}, 'Productivity scheduler stopped');
  }

  async tick(now: Date = new Date()): Promise<number> {
    if (this.isStopped || this.isTicking) {
      return 0;
    }
    if (this.gateway.getStatus().connection !== 'open') {
      return 0;
    }

    this.isTicking = true;
    let processed = 0;

    try {
      processed += await this.processDuePomodoros(now);
      processed += await this.processDueCountdowns(now);
      processed += await this.processDueBriefings(now);
    } catch (error) {
      this.logger.error({ err: error }, 'Productivity scheduler tick failed');
      void this.errorNotifier?.notify('productivity-scheduler', error);
    } finally {
      this.isTicking = false;
    }

    return processed;
  }

  private async processDuePomodoros(now: Date): Promise<number> {
    const due = await this.pomodoros.listDueSessions(now.toISOString(), 10);
    let count = 0;

    for (const s of due) {
      if (this.isStopped) break;
      const labelText = s.label ? ` (${s.label})` : '';

      if (s.phase === 'work') {
        const nextRoundsDone = s.roundsDone + 1;
        if (nextRoundsDone >= s.roundsTotal) {
          await this.pomodoros.updateSessionState(s.id, {
            phase: 'completed',
            roundsDone: nextRoundsDone,
            phaseEndsAt: now,
            isActive: false,
          });
          await this.gateway.sendText(
            s.chatId,
            `*Pomodoro Selesai!*${labelText}\nSeluruh ${s.roundsTotal} ronde kerja (${s.workMinutes}m) tuntas.`,
          );
        } else {
          const breakEnds = new Date(now.getTime() + s.breakMinutes * 60_000);
          await this.pomodoros.updateSessionState(s.id, {
            phase: 'break',
            roundsDone: nextRoundsDone,
            phaseEndsAt: breakEnds,
            isActive: true,
          });
          await this.gateway.sendText(
            s.chatId,
            `*Waktunya Istirahat!*${labelText}\nRonde ${nextRoundsDone}/${s.roundsTotal} selesai. Istirahat ${s.breakMinutes} menit.`,
          );
        }
        count += 1;
      } else if (s.phase === 'break') {
        const workEnds = new Date(now.getTime() + s.workMinutes * 60_000);
        await this.pomodoros.updateSessionState(s.id, {
          phase: 'work',
          roundsDone: s.roundsDone,
          phaseEndsAt: workEnds,
          isActive: true,
        });
        await this.gateway.sendText(
          s.chatId,
          `*Mulai Fokus Ronde ${s.roundsDone + 1}/${s.roundsTotal}!*${labelText}\nDurasi kerja: ${s.workMinutes} menit.`,
        );
        count += 1;
      }
    }

    return count;
  }

  private async processDueCountdowns(now: Date): Promise<number> {
    const due = await this.countdowns.listDueCountdowns(now.toISOString(), 10);
    let count = 0;

    for (const c of due) {
      if (this.isStopped) break;
      await this.countdowns.markNotified(c.id, now.toISOString());
      await this.gateway.sendText(
        c.chatId,
        `*Countdown Tercapai!*\n- Target: ${c.title}\n- ID: \`${c.shortId}\``,
      );
      count += 1;
    }

    return count;
  }

  private async processDueBriefings(now: Date): Promise<number> {
    const wib = getWibDateParts(now);
    const due = await this.dailyBriefings.listDueBriefings(wib.timeStr, wib.dateStr);
    let count = 0;

    for (const b of due) {
      if (this.isStopped) break;
      const claimed = await this.dailyBriefings.markSent(b.userId, wib.dateStr);
      if (!claimed) {
        continue;
      }
      const text = await buildDailyBriefingText(b.userId, {
        todos: this.todos,
        scheduledTasks: this.scheduledTasks,
        countdowns: this.countdowns,
        weatherCity: b.includeWeatherCity,
        now,
      });
      await this.gateway.sendText(b.chatId, text);
      count += 1;
    }

    return count;
  }
}
