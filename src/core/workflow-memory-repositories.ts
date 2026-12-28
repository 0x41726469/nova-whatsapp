import { randomUUID } from 'node:crypto';
import type {
  AgentRunRecord,
  AgentRunRepository,
  AutomationWorkflowRecord,
  WorkflowRepository,
  WorkflowRunRecord,
  WorkflowStatus,
  WorkflowStepDef,
  WorkflowTriggerType,
} from './repositories.js';

export class InMemoryWorkflowRepository implements WorkflowRepository {
  private readonly workflows = new Map<string, AutomationWorkflowRecord>();
  private readonly runs: WorkflowRunRecord[] = [];

  async createWorkflow(input: {
    shortId: string;
    userId: string;
    chatId: string;
    name: string;
    description?: string | null;
    triggerType: WorkflowTriggerType;
    triggerConfig?: Record<string, unknown>;
    steps: WorkflowStepDef[];
    status: WorkflowStatus;
  }): Promise<AutomationWorkflowRecord> {
    const now = new Date().toISOString();
    const record: AutomationWorkflowRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      userId: input.userId,
      chatId: input.chatId,
      name: input.name,
      description: input.description ?? null,
      triggerType: input.triggerType,
      triggerConfig: { ...(input.triggerConfig ?? {}) },
      steps: input.steps.map((s) => ({ ...s })),
      status: input.status,
      lastRunAt: null,
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.workflows.set(record.id, record);
    return { ...record, steps: record.steps.map((s) => ({ ...s })) };
  }

  async listByUser(userId: string): Promise<AutomationWorkflowRecord[]> {
    return Array.from(this.workflows.values())
      .filter((w) => w.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((w) => ({ ...w, steps: w.steps.map((s) => ({ ...s })) }));
  }

  async getByUser(userId: string, shortId: string): Promise<AutomationWorkflowRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const w of this.workflows.values()) {
      if (w.userId === userId && w.shortId.toLowerCase() === needle) {
        return { ...w, steps: w.steps.map((s) => ({ ...s })) };
      }
    }
    return null;
  }

  async listActiveByTrigger(triggerType: WorkflowTriggerType): Promise<AutomationWorkflowRecord[]> {
    return Array.from(this.workflows.values())
      .filter((w) => w.status === 'active' && w.triggerType === triggerType)
      .map((w) => ({ ...w, steps: w.steps.map((s) => ({ ...s })) }));
  }

  async setStatus(userId: string, shortId: string, status: WorkflowStatus): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const w of this.workflows.values()) {
      if (w.userId === userId && w.shortId.toLowerCase() === needle) {
        w.status = status;
        w.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const [id, w] of this.workflows.entries()) {
      if (w.userId === userId && w.shortId.toLowerCase() === needle) {
        this.workflows.delete(id);
        return true;
      }
    }
    return false;
  }

  async recordRun(input: {
    workflowId: string;
    userId: string;
    status: 'success' | 'failed' | 'aborted';
    stepsLog: Array<Record<string, unknown>>;
    errorMessage?: string | null;
    startedAt: string;
    finishedAt: string;
  }): Promise<WorkflowRunRecord> {
    const wf = this.workflows.get(input.workflowId);
    if (wf) {
      wf.lastRunAt = input.finishedAt;
      wf.runCount += 1;
      wf.updatedAt = input.finishedAt;
    }
    const run: WorkflowRunRecord = {
      id: randomUUID(),
      workflowId: input.workflowId,
      userId: input.userId,
      status: input.status,
      stepsLog: input.stepsLog.map((s) => ({ ...s })),
      errorMessage: input.errorMessage ?? null,
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
    };
    this.runs.unshift(run);
    if (this.runs.length > 200) this.runs.length = 200;
    return { ...run };
  }

  async listRuns(workflowId: string, userId: string, limit = 5): Promise<WorkflowRunRecord[]> {
    return this.runs
      .filter((r) => r.workflowId === workflowId && r.userId === userId)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
}

export class InMemoryAgentRunRepository implements AgentRunRepository {
  private readonly runs: AgentRunRecord[] = [];

  async createRun(input: {
    userId: string;
    goal: string;
    status: 'completed' | 'max_steps' | 'failed';
    stepsTaken: number;
    trace: Array<Record<string, unknown>>;
    finalAnswer: string | null;
  }): Promise<AgentRunRecord> {
    const record: AgentRunRecord = {
      id: randomUUID(),
      userId: input.userId,
      goal: input.goal,
      status: input.status,
      stepsTaken: input.stepsTaken,
      trace: input.trace.map((t) => ({ ...t })),
      finalAnswer: input.finalAnswer,
      createdAt: new Date().toISOString(),
    };
    this.runs.unshift(record);
    if (this.runs.length > 100) this.runs.length = 100;
    return { ...record };
  }

  async listByUser(userId: string, limit = 5): Promise<AgentRunRecord[]> {
    return this.runs
      .filter((r) => r.userId === userId)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
}
