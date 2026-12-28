import type { ErrorNotifier } from './error-notifier.js';
import type { ScheduledTaskRepository } from './repositories.js';
import type { CommandLogger, MessagingGateway } from './types.js';
import { computeNextRecurrenceRunAt } from './wib-time.js';

export interface ReminderSchedulerOptions {
  taskRepository: ScheduledTaskRepository;
  gateway: MessagingGateway;
  logger: CommandLogger;
  errorNotifier?: ErrorNotifier;
  pollIntervalMs?: number;
  batchSize?: number;
  sendDelayMs?: number;
  staleTimeoutMs?: number;
  recoveryIntervalMs?: number;
}

/**
 * Polls due scheduled reminders using atomic claim locking and sends them
 * with a safe inter-message delay to avoid WhatsApp bursts.
 */
export class ReminderScheduler {
  private readonly taskRepository: ScheduledTaskRepository;
  private readonly gateway: MessagingGateway;
  private readonly logger: CommandLogger;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly sendDelayMs: number;
  private readonly errorNotifier: ErrorNotifier | undefined;
  private readonly staleTimeoutMs: number;
  private readonly recoveryIntervalMs: number;

  private timer: NodeJS.Timeout | null = null;
  private recoveryTimer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private isStopped = false;

  constructor(options: ReminderSchedulerOptions) {
    this.taskRepository = options.taskRepository;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.errorNotifier = options.errorNotifier;
    this.pollIntervalMs = options.pollIntervalMs ?? 15_000;
    this.batchSize = options.batchSize ?? 10;
    this.sendDelayMs = options.sendDelayMs ?? 350;
    this.staleTimeoutMs = options.staleTimeoutMs ?? 300_000;
    this.recoveryIntervalMs = options.recoveryIntervalMs ?? 600_000;
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.isStopped = false;
    void this.recoverStaleTasks();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.recoveryTimer = setInterval(() => {
      void this.recoverStaleTasks();
    }, this.recoveryIntervalMs);
    this.logger.info(
      { pollIntervalMs: this.pollIntervalMs, staleTimeoutMs: this.staleTimeoutMs },
      'Reminder scheduler started',
    );
  }

  stop(): void {
    this.isStopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.recoveryTimer !== null) {
      clearInterval(this.recoveryTimer);
      this.recoveryTimer = null;
    }
    this.logger.info({}, 'Reminder scheduler stopped');
  }

  async recoverStaleTasks(): Promise<{ recoveredPending: number; markedFailed: number }> {
    try {
      const staleBeforeIso = new Date(Date.now() - this.staleTimeoutMs).toISOString();
      const result = await this.taskRepository.recoverStaleProcessingTasks(staleBeforeIso);
      if (result.recoveredPending > 0 || result.markedFailed > 0) {
        this.logger.warn(
          {
            recoveredPending: result.recoveredPending,
            markedFailed: result.markedFailed,
          },
          'Recovered stale scheduled tasks',
        );
      }
      return result;
    } catch (error) {
      this.logger.error({ err: error }, 'Failed to recover stale scheduled tasks');
      void this.errorNotifier?.notify('reminder-recovery', error);
      return { recoveredPending: 0, markedFailed: 0 };
    }
  }

  async tick(): Promise<number> {
    if (this.isStopped || this.isTicking) {
      return 0;
    }

    if (this.gateway.getStatus().connection !== 'open') {
      return 0;
    }

    this.isTicking = true;
    let processedCount = 0;

    try {
      const dueTasks = await this.taskRepository.claimDueTasks(this.batchSize);
      for (let i = 0; i < dueTasks.length; i++) {
        if (this.isStopped) {
          break;
        }

        const task = dueTasks[i]!;
        const reminderText =
          typeof task.payload.message === 'string' && task.payload.message.trim()
            ? task.payload.message.trim()
            : 'Reminder!';

        try {
          if (task.isPaused) {
            await this.taskRepository.rescheduleRecurringTask(
              task.id,
              new Date(task.runAt),
              new Date(),
            );
            continue;
          }

          const messageOut =
            task.taskType === 'scheduled_message'
              ? reminderText
              : `${task.recurrenceRule ? `*Recurring Reminder* (${task.recurrenceRule})` : '*Reminder*'}\n${reminderText}`;
          await this.gateway.sendText(task.chatId, messageOut);

          if (task.recurrenceRule) {
            const now = new Date();
            const nextRunAt = computeNextRecurrenceRunAt(
              task.recurrenceRule,
              new Date(task.runAt),
              now,
            );
            await this.taskRepository.rescheduleRecurringTask(task.id, nextRunAt, now);
          } else {
            await this.taskRepository.markSent(task.id);
          }
          processedCount += 1;
        } catch (error) {
          const errMessage = error instanceof Error ? error.message : String(error);
          this.logger.error({ err: error, taskId: task.id, chatId: task.chatId }, 'Failed to deliver reminder');
          await this.taskRepository.markFailed(task.id, errMessage).catch((markErr) => {
            this.logger.error({ err: markErr, taskId: task.id }, 'Failed to mark reminder as failed');
          });
        }

        if (i < dueTasks.length - 1 && this.sendDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.sendDelayMs));
        }
      }
    } catch (error) {
      this.logger.error({ err: error }, 'Reminder scheduler tick failed');
      void this.errorNotifier?.notify('reminder-scheduler', error);
    } finally {
      this.isTicking = false;
    }

    return processedCount;
  }
}
