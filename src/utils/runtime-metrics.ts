import { monitorEventLoopDelay } from 'node:perf_hooks';

export type JobCategory = 'ai' | 'media' | 'downloader' | 'rmbg' | 'screenshot';

export const bootedAt = new Date();

const activeJobs: Record<JobCategory, number> = {
  ai: 0,
  media: 0,
  downloader: 0,
  rmbg: 0,
  screenshot: 0,
};

let loopHistogram: ReturnType<typeof monitorEventLoopDelay> | null = null;

export function startEventLoopMonitor(): void {
  if (loopHistogram) {
    return;
  }
  loopHistogram = monitorEventLoopDelay({ resolution: 20 });
  loopHistogram.enable();
}

export function getEventLoopLagP95Ms(): number {
  if (!loopHistogram) {
    return 0;
  }
  const ns = loopHistogram.percentile(95);
  return Number.isFinite(ns) ? Math.round((ns / 1_000_000) * 100) / 100 : 0;
}

export async function trackJob<T>(category: JobCategory, fn: () => Promise<T>): Promise<T> {
  activeJobs[category] += 1;
  try {
    return await fn();
  } finally {
    activeJobs[category] = Math.max(0, activeJobs[category] - 1);
  }
}

export function getActiveJobCounts(): Record<JobCategory, number> {
  return { ...activeJobs };
}
