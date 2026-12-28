import type {
  AgentRunRecord,
  AgentRunRepository,
  AutomationWorkflowRecord,
  WorkflowRepository,
  WorkflowRunRecord,
  WorkflowStatus,
  WorkflowStepDef,
  WorkflowTriggerType,
} from '../../core/repositories.js';
import type { TypedSupabaseClient } from './client.js';
import type { Database } from './database.types.js';

export class SupabaseWorkflowRepository implements WorkflowRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['automation_workflows']['Row']): AutomationWorkflowRecord {
    const steps = Array.isArray(row.steps_json)
      ? (row.steps_json as unknown as WorkflowStepDef[])
      : [];
    const triggerConfig =
      row.trigger_config && typeof row.trigger_config === 'object' && !Array.isArray(row.trigger_config)
        ? (row.trigger_config as Record<string, unknown>)
        : {};
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      chatId: row.chat_id,
      name: row.name,
      description: row.description,
      triggerType: row.trigger_type,
      triggerConfig,
      steps,
      status: row.status,
      lastRunAt: row.last_run_at,
      runCount: row.run_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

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
    const { data, error } = await this.client
      .from('automation_workflows')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        chat_id: input.chatId,
        name: input.name,
        description: input.description ?? null,
        trigger_type: input.triggerType,
        trigger_config: input.triggerConfig ?? {},
        steps_json: input.steps as unknown as Array<Record<string, unknown>>,
        status: input.status,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase automation_workflows insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string): Promise<AutomationWorkflowRecord[]> {
    const { data, error } = await this.client
      .from('automation_workflows')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });
    if (error) throw new Error(`Supabase automation_workflows list failed: ${error.message}`);
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<AutomationWorkflowRecord | null> {
    const { data, error } = await this.client
      .from('automation_workflows')
      .select('*')
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .maybeSingle();
    if (error) throw new Error(`Supabase automation_workflows get failed: ${error.message}`);
    return data ? this.mapRow(data) : null;
  }

  async listActiveByTrigger(triggerType: WorkflowTriggerType): Promise<AutomationWorkflowRecord[]> {
    const { data, error } = await this.client
      .from('automation_workflows')
      .select('*')
      .eq('status', 'active')
      .eq('trigger_type', triggerType);
    if (error) throw new Error(`Supabase automation_workflows trigger list failed: ${error.message}`);
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async setStatus(userId: string, shortId: string, status: WorkflowStatus): Promise<boolean> {
    const { data, error } = await this.client
      .from('automation_workflows')
      .update({ status })
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');
    if (error) throw new Error(`Supabase automation_workflows setStatus failed: ${error.message}`);
    return (data?.length ?? 0) > 0;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('automation_workflows')
      .delete()
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');
    if (error) throw new Error(`Supabase automation_workflows delete failed: ${error.message}`);
    return (data?.length ?? 0) > 0;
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
    const { data: wf } = await this.client
      .from('automation_workflows')
      .select('run_count')
      .eq('id', input.workflowId)
      .maybeSingle();
    await this.client
      .from('automation_workflows')
      .update({ last_run_at: input.finishedAt, run_count: (wf?.run_count ?? 0) + 1 })
      .eq('id', input.workflowId);

    const { data, error } = await this.client
      .from('workflow_runs')
      .insert({
        workflow_id: input.workflowId,
        user_id: input.userId,
        status: input.status,
        steps_log: input.stepsLog,
        error_message: input.errorMessage ?? null,
        started_at: input.startedAt,
        finished_at: input.finishedAt,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase workflow_runs insert failed: ${error?.message ?? 'no row'}`);
    }
    return {
      id: data.id,
      workflowId: data.workflow_id,
      userId: data.user_id,
      status: data.status,
      stepsLog: Array.isArray(data.steps_log) ? (data.steps_log as Array<Record<string, unknown>>) : [],
      errorMessage: data.error_message,
      startedAt: data.started_at,
      finishedAt: data.finished_at,
    };
  }

  async listRuns(workflowId: string, userId: string, limit = 5): Promise<WorkflowRunRecord[]> {
    const { data, error } = await this.client
      .from('workflow_runs')
      .select('*')
      .eq('workflow_id', workflowId)
      .eq('user_id', userId)
      .order('started_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(`Supabase workflow_runs list failed: ${error.message}`);
    return (data ?? []).map((row) => ({
      id: row.id,
      workflowId: row.workflow_id,
      userId: row.user_id,
      status: row.status,
      stepsLog: Array.isArray(row.steps_log) ? (row.steps_log as Array<Record<string, unknown>>) : [],
      errorMessage: row.error_message,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    }));
  }
}

export class SupabaseAgentRunRepository implements AgentRunRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async createRun(input: {
    userId: string;
    goal: string;
    status: 'completed' | 'max_steps' | 'failed';
    stepsTaken: number;
    trace: Array<Record<string, unknown>>;
    finalAnswer: string | null;
  }): Promise<AgentRunRecord> {
    const { data, error } = await this.client
      .from('agent_runs')
      .insert({
        user_id: input.userId,
        goal: input.goal,
        status: input.status,
        steps_taken: input.stepsTaken,
        trace_json: input.trace,
        final_answer: input.finalAnswer,
      })
      .select()
      .single();
    if (error || !data) {
      throw new Error(`Supabase agent_runs insert failed: ${error?.message ?? 'no row'}`);
    }
    return {
      id: data.id,
      userId: data.user_id,
      goal: data.goal,
      status: data.status,
      stepsTaken: data.steps_taken,
      trace: Array.isArray(data.trace_json) ? (data.trace_json as Array<Record<string, unknown>>) : [],
      finalAnswer: data.final_answer,
      createdAt: data.created_at,
    };
  }

  async listByUser(userId: string, limit = 5): Promise<AgentRunRecord[]> {
    const { data, error } = await this.client
      .from('agent_runs')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(`Supabase agent_runs list failed: ${error.message}`);
    return (data ?? []).map((row) => ({
      id: row.id,
      userId: row.user_id,
      goal: row.goal,
      status: row.status,
      stepsTaken: row.steps_taken,
      trace: Array.isArray(row.trace_json) ? (row.trace_json as Array<Record<string, unknown>>) : [],
      finalAnswer: row.final_answer,
      createdAt: row.created_at,
    }));
  }
}
