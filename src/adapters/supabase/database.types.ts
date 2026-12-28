import type { JsonValue } from '../../core/repositories.js';

export type JsonRecord = { [key: string]: JsonValue | undefined };

export interface Database {
  public: {
    Tables: {
      bot_config: {
        Row: {
          id: string;
          key: string;
          value: JsonValue;
          description: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          key: string;
          value?: JsonValue;
          description?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          key?: string;
          value?: JsonValue;
          description?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      bot_users: {
        Row: {
          id: string;
          phone_number: string | null;
          lid: string | null;
          display_name: string | null;
          role: 'owner' | 'user' | 'blocked';
          is_active: boolean;
          last_seen_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          phone_number?: string | null;
          lid?: string | null;
          display_name?: string | null;
          role?: 'owner' | 'user' | 'blocked';
          is_active?: boolean;
          last_seen_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          phone_number?: string | null;
          lid?: string | null;
          display_name?: string | null;
          role?: 'owner' | 'user' | 'blocked';
          is_active?: boolean;
          last_seen_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      plugin_registry: {
        Row: {
          id: string;
          name: string;
          version: string;
          description: string;
          enabled: boolean;
          is_protected: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          version: string;
          description?: string;
          enabled?: boolean;
          is_protected?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          version?: string;
          description?: string;
          enabled?: boolean;
          is_protected?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      plugin_settings: {
        Row: {
          id: string;
          plugin_id: string;
          config: Record<string, unknown>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          plugin_id: string;
          config?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          plugin_id?: string;
          config?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'plugin_settings_plugin_id_fkey';
            columns: ['plugin_id'];
            isOneToOne: true;
            referencedRelation: 'plugin_registry';
            referencedColumns: ['id'];
          },
        ];
      };
      usage_logs: {
        Row: {
          id: string;
          user_id: string | null;
          command_name: string;
          plugin_name: string;
          chat_id: string;
          is_group: boolean;
          success: boolean;
          duration_ms: number | null;
          error_message: string | null;
          metadata: Record<string, unknown>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          command_name: string;
          plugin_name?: string;
          chat_id: string;
          is_group?: boolean;
          success?: boolean;
          duration_ms?: number | null;
          error_message?: string | null;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string | null;
          command_name?: string;
          plugin_name?: string;
          chat_id?: string;
          is_group?: boolean;
          success?: boolean;
          duration_ms?: number | null;
          error_message?: string | null;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'usage_logs_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      user_preferences: {
        Row: {
          id: string;
          user_id: string;
          preferred_language: string;
          preferred_model: string | null;
          sticker_pack_name: string | null;
          sticker_pack_author: string | null;
          save_chat_history: boolean;
          active_persona_key: string | null;
          custom_system_prompt: string | null;
          timezone: string;
          settings: Record<string, unknown>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          preferred_language?: string;
          preferred_model?: string | null;
          sticker_pack_name?: string | null;
          sticker_pack_author?: string | null;
          save_chat_history?: boolean;
          active_persona_key?: string | null;
          custom_system_prompt?: string | null;
          timezone?: string;
          settings?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          preferred_language?: string;
          preferred_model?: string | null;
          sticker_pack_name?: string | null;
          sticker_pack_author?: string | null;
          save_chat_history?: boolean;
          active_persona_key?: string | null;
          custom_system_prompt?: string | null;
          timezone?: string;
          settings?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'user_preferences_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      conversations: {
        Row: {
          id: string;
          user_id: string | null;
          chat_id: string;
          title: string | null;
          is_group: boolean;
          metadata: Record<string, unknown>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          chat_id: string;
          title?: string | null;
          is_group?: boolean;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string | null;
          chat_id?: string;
          title?: string | null;
          is_group?: boolean;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'conversations_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      messages: {
        Row: {
          id: string;
          conversation_id: string;
          user_id: string | null;
          role: 'user' | 'assistant' | 'system';
          content: string;
          wa_message_id: string | null;
          metadata: Record<string, unknown>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          conversation_id: string;
          user_id?: string | null;
          role: 'user' | 'assistant' | 'system';
          content: string;
          wa_message_id?: string | null;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          conversation_id?: string;
          user_id?: string | null;
          role?: 'user' | 'assistant' | 'system';
          content?: string;
          wa_message_id?: string | null;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'messages_conversation_id_fkey';
            columns: ['conversation_id'];
            isOneToOne: false;
            referencedRelation: 'conversations';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'messages_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      token_wallets: {
        Row: {
          id: string;
          user_id: string;
          balance: number;
          lifetime_earned: number;
          lifetime_spent: number;
          last_daily_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          balance?: number;
          lifetime_earned?: number;
          lifetime_spent?: number;
          last_daily_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          balance?: number;
          lifetime_earned?: number;
          lifetime_spent?: number;
          last_daily_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'token_wallets_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      token_transactions: {
        Row: {
          id: string;
          wallet_id: string;
          amount: number;
          balance_after: number;
          tx_type: 'credit' | 'debit' | 'reward' | 'refund' | 'adjustment';
          reason: string;
          reference_id: string | null;
          metadata: Record<string, unknown>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          wallet_id: string;
          amount: number;
          balance_after: number;
          tx_type: 'credit' | 'debit' | 'reward' | 'refund' | 'adjustment';
          reason: string;
          reference_id?: string | null;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          wallet_id?: string;
          amount?: number;
          balance_after?: number;
          tx_type?: 'credit' | 'debit' | 'reward' | 'refund' | 'adjustment';
          reason?: string;
          reference_id?: string | null;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'token_transactions_wallet_id_fkey';
            columns: ['wallet_id'];
            isOneToOne: false;
            referencedRelation: 'token_wallets';
            referencedColumns: ['id'];
          },
        ];
      };
      scheduled_tasks: {
        Row: {
          id: string;
          user_id: string | null;
          chat_id: string;
          task_type: string;
          payload: Record<string, unknown>;
          cron_expression: string | null;
          run_at: string;
          status:
            | 'pending'
            | 'processing'
            | 'running'
            | 'sent'
            | 'completed'
            | 'failed'
            | 'cancelled';
          attempts: number;
          last_error: string | null;
          recurrence_rule: string | null;
          is_paused: boolean;
          last_run_at: string | null;
          parent_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          chat_id: string;
          task_type: string;
          payload?: Record<string, unknown>;
          cron_expression?: string | null;
          run_at: string;
          status?:
            | 'pending'
            | 'processing'
            | 'running'
            | 'sent'
            | 'completed'
            | 'failed'
            | 'cancelled';
          attempts?: number;
          last_error?: string | null;
          recurrence_rule?: string | null;
          is_paused?: boolean;
          last_run_at?: string | null;
          parent_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string | null;
          chat_id?: string;
          task_type?: string;
          payload?: Record<string, unknown>;
          cron_expression?: string | null;
          run_at?: string;
          status?:
            | 'pending'
            | 'processing'
            | 'running'
            | 'sent'
            | 'completed'
            | 'failed'
            | 'cancelled';
          attempts?: number;
          last_error?: string | null;
          recurrence_rule?: string | null;
          is_paused?: boolean;
          last_run_at?: string | null;
          parent_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'scheduled_tasks_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      sticker_packs: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          author: string;
          entries: Array<{ hash: string; isAnimated: boolean; addedAt: string }>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          author?: string;
          entries?: Array<{ hash: string; isAnimated: boolean; addedAt: string }>;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          author?: string;
          entries?: Array<{ hash: string; isAnimated: boolean; addedAt: string }>;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'sticker_packs_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      uptime_monitors: {
        Row: {
          id: string;
          user_id: string;
          chat_id: string;
          target: string;
          interval_minutes: number;
          is_active: boolean;
          last_status: 'unknown' | 'up' | 'down';
          last_status_code: number | null;
          last_latency_ms: number | null;
          avg_latency_ms: number | null;
          min_latency_ms: number | null;
          max_latency_ms: number | null;
          total_checks: number;
          total_up: number;
          last_error: string | null;
          next_check_at: string;
          last_checked_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          chat_id: string;
          target: string;
          interval_minutes?: number;
          is_active?: boolean;
          last_status?: 'unknown' | 'up' | 'down';
          last_status_code?: number | null;
          last_latency_ms?: number | null;
          avg_latency_ms?: number | null;
          min_latency_ms?: number | null;
          max_latency_ms?: number | null;
          total_checks?: number;
          total_up?: number;
          last_error?: string | null;
          next_check_at?: string;
          last_checked_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          chat_id?: string;
          target?: string;
          interval_minutes?: number;
          is_active?: boolean;
          last_status?: 'unknown' | 'up' | 'down';
          last_status_code?: number | null;
          last_latency_ms?: number | null;
          avg_latency_ms?: number | null;
          min_latency_ms?: number | null;
          max_latency_ms?: number | null;
          total_checks?: number;
          total_up?: number;
          last_error?: string | null;
          next_check_at?: string;
          last_checked_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'uptime_monitors_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      bot_polls: {
        Row: {
          id: string;
          short_id: string;
          chat_id: string;
          message_id: string;
          creator_jid: string;
          question: string;
          options: string[];
          selectable_count: number;
          poll_enc_key_b64: string | null;
          raw_message_json: Record<string, unknown> | null;
          votes_json: Record<string, string[]>;
          is_closed: boolean;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          chat_id: string;
          message_id: string;
          creator_jid: string;
          question: string;
          options?: string[];
          selectable_count?: number;
          poll_enc_key_b64?: string | null;
          raw_message_json?: Record<string, unknown> | null;
          votes_json?: Record<string, string[]>;
          is_closed?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          chat_id?: string;
          message_id?: string;
          creator_jid?: string;
          question?: string;
          options?: string[];
          selectable_count?: number;
          poll_enc_key_b64?: string | null;
          raw_message_json?: Record<string, unknown> | null;
          votes_json?: Record<string, string[]>;
          is_closed?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'bot_polls_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      group_settings: {
        Row: {
          chat_id: string;
          welcome_enabled: boolean;
          welcome_message: string | null;
          leave_enabled: boolean;
          events_enabled: boolean;
          interactive_enabled: boolean;
          updated_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          chat_id: string;
          welcome_enabled?: boolean;
          welcome_message?: string | null;
          leave_enabled?: boolean;
          events_enabled?: boolean;
          interactive_enabled?: boolean;
          updated_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          chat_id?: string;
          welcome_enabled?: boolean;
          welcome_message?: string | null;
          leave_enabled?: boolean;
          events_enabled?: boolean;
          interactive_enabled?: boolean;
          updated_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'group_settings_updated_by_fkey';
            columns: ['updated_by'];
            isOneToOne: false;
            referencedRelation: 'bot_users';
            referencedColumns: ['id'];
          },
        ];
      };
      user_todos: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          title: string;
          category: string;
          priority: 'low' | 'medium' | 'high';
          due_at: string | null;
          is_done: boolean;
          done_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          title: string;
          category?: string;
          priority?: 'low' | 'medium' | 'high';
          due_at?: string | null;
          is_done?: boolean;
          done_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          title?: string;
          category?: string;
          priority?: 'low' | 'medium' | 'high';
          due_at?: string | null;
          is_done?: boolean;
          done_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_notes: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          title: string;
          content: string;
          tags: string[];
          is_pinned: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          title: string;
          content: string;
          tags?: string[];
          is_pinned?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          title?: string;
          content?: string;
          tags?: string[];
          is_pinned?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_countdowns: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          title: string;
          target_at: string;
          notify_on_reach: boolean;
          notified_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          title: string;
          target_at: string;
          notify_on_reach?: boolean;
          notified_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          chat_id?: string;
          title?: string;
          target_at?: string;
          notify_on_reach?: boolean;
          notified_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      pomodoro_sessions: {
        Row: {
          id: string;
          user_id: string;
          chat_id: string;
          label: string | null;
          phase: 'work' | 'break' | 'completed' | 'cancelled';
          work_minutes: number;
          break_minutes: number;
          rounds_total: number;
          rounds_done: number;
          phase_ends_at: string;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          chat_id: string;
          label?: string | null;
          phase: 'work' | 'break' | 'completed' | 'cancelled';
          work_minutes: number;
          break_minutes: number;
          rounds_total: number;
          rounds_done?: number;
          phase_ends_at: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          chat_id?: string;
          label?: string | null;
          phase?: 'work' | 'break' | 'completed' | 'cancelled';
          work_minutes?: number;
          break_minutes?: number;
          rounds_total?: number;
          rounds_done?: number;
          phase_ends_at?: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      daily_briefing_settings: {
        Row: {
          user_id: string;
          chat_id: string;
          enabled: boolean;
          send_time_wib: string;
          include_weather_city: string | null;
          last_sent_date: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          chat_id: string;
          enabled?: boolean;
          send_time_wib?: string;
          include_weather_city?: string | null;
          last_sent_date?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          chat_id?: string;
          enabled?: boolean;
          send_time_wib?: string;
          include_weather_city?: string | null;
          last_sent_date?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_bookmarks: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          title: string;
          url: string;
          tags: string[];
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          title: string;
          url: string;
          tags?: string[];
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          title?: string;
          url?: string;
          tags?: string[];
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_habits: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          name: string;
          target_per_week: number;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          name: string;
          target_per_week?: number;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          name?: string;
          target_per_week?: number;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_habit_logs: {
        Row: {
          id: string;
          habit_id: string;
          user_id: string;
          log_date: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          habit_id: string;
          user_id: string;
          log_date: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          habit_id?: string;
          user_id?: string;
          log_date?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      user_expenses: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          type: 'expense' | 'income';
          amount_idr: number;
          category: string;
          note: string | null;
          tx_date: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          type: 'expense' | 'income';
          amount_idr: number;
          category: string;
          note?: string | null;
          tx_date: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          type?: 'expense' | 'income';
          amount_idr?: number;
          category?: string;
          note?: string | null;
          tx_date?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_budgets: {
        Row: {
          id: string;
          user_id: string;
          category: string;
          monthly_limit_idr: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          category?: string;
          monthly_limit_idr: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          category?: string;
          monthly_limit_idr?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_journals: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          entry_date: string;
          mood: string | null;
          content: string;
          tags: string[];
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          entry_date: string;
          mood?: string | null;
          content: string;
          tags?: string[];
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          entry_date?: string;
          mood?: string | null;
          content?: string;
          tags?: string[];
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_clips: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          label: string | null;
          content: string;
          is_pinned: boolean;
          expires_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          label?: string | null;
          content: string;
          is_pinned?: boolean;
          expires_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          label?: string | null;
          content?: string;
          is_pinned?: boolean;
          expires_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_files: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          display_name: string;
          storage_name: string;
          mime_type: string;
          size_bytes: number;
          tag: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          display_name: string;
          storage_name: string;
          mime_type: string;
          size_bytes: number;
          tag?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          display_name?: string;
          storage_name?: string;
          mime_type?: string;
          size_bytes?: number;
          tag?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_calendar_events: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          uid: string;
          title: string;
          description: string | null;
          location: string | null;
          start_at: string;
          end_at: string | null;
          all_day: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          uid: string;
          title: string;
          description?: string | null;
          location?: string | null;
          start_at: string;
          end_at?: string | null;
          all_day?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          uid?: string;
          title?: string;
          description?: string | null;
          location?: string | null;
          start_at?: string;
          end_at?: string | null;
          all_day?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_voice_notes: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          title: string | null;
          transcript: string | null;
          duration_sec: number | null;
          storage_name: string | null;
          mime_type: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          title?: string | null;
          transcript?: string | null;
          duration_sec?: number | null;
          storage_name?: string | null;
          mime_type?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          title?: string | null;
          transcript?: string | null;
          duration_sec?: number | null;
          storage_name?: string | null;
          mime_type?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_kb_entries: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          title: string;
          content: string;
          source_url: string | null;
          tags: string[];
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          title: string;
          content: string;
          source_url?: string | null;
          tags?: string[];
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          title?: string;
          content?: string;
          source_url?: string | null;
          tags?: string[];
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      auto_reply_rules: {
        Row: {
          id: string;
          short_id: string;
          scope_chat_id: string;
          owner_user_id: string;
          name: string;
          match_mode: 'always' | 'exact' | 'contains' | 'startswith' | 'word';
          trigger_text: string | null;
          response_text: string;
          cooldown_sec: number;
          active_hours_wib: string | null;
          is_enabled: boolean;
          last_triggered_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          scope_chat_id: string;
          owner_user_id: string;
          name: string;
          match_mode: 'always' | 'exact' | 'contains' | 'startswith' | 'word';
          trigger_text?: string | null;
          response_text: string;
          cooldown_sec?: number;
          active_hours_wib?: string | null;
          is_enabled?: boolean;
          last_triggered_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          scope_chat_id?: string;
          owner_user_id?: string;
          name?: string;
          match_mode?: 'always' | 'exact' | 'contains' | 'startswith' | 'word';
          trigger_text?: string | null;
          response_text?: string;
          cooldown_sec?: number;
          active_hours_wib?: string | null;
          is_enabled?: boolean;
          last_triggered_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      keyword_triggers: {
        Row: {
          id: string;
          short_id: string;
          chat_id: string;
          created_by: string;
          keyword: string;
          match_mode: 'exact' | 'contains' | 'startswith' | 'word';
          action_type: 'reply' | 'react' | 'alias';
          action_value: string;
          cooldown_sec: number;
          is_enabled: boolean;
          trigger_count: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          chat_id: string;
          created_by: string;
          keyword: string;
          match_mode: 'exact' | 'contains' | 'startswith' | 'word';
          action_type: 'reply' | 'react' | 'alias';
          action_value: string;
          cooldown_sec?: number;
          is_enabled?: boolean;
          trigger_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          chat_id?: string;
          created_by?: string;
          keyword?: string;
          match_mode?: 'exact' | 'contains' | 'startswith' | 'word';
          action_type?: 'reply' | 'react' | 'alias';
          action_value?: string;
          cooldown_sec?: number;
          is_enabled?: boolean;
          trigger_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_afk_status: {
        Row: {
          user_id: string;
          is_afk: boolean;
          reason: string | null;
          since_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          is_afk?: boolean;
          reason?: string | null;
          since_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          is_afk?: boolean;
          reason?: string | null;
          since_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      rss_subscriptions: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          title: string;
          feed_url: string;
          interval_minutes: number;
          seen_guids: string[];
          fail_count: number;
          last_error: string | null;
          last_checked_at: string | null;
          is_enabled: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          title: string;
          feed_url: string;
          interval_minutes?: number;
          seen_guids?: string[];
          fail_count?: number;
          last_error?: string | null;
          last_checked_at?: string | null;
          is_enabled?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          chat_id?: string;
          title?: string;
          feed_url?: string;
          interval_minutes?: number;
          seen_guids?: string[];
          fail_count?: number;
          last_error?: string | null;
          last_checked_at?: string | null;
          is_enabled?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      web_change_monitors: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          label: string;
          url: string;
          interval_minutes: number;
          last_hash: string | null;
          last_snippet: string | null;
          fail_count: number;
          last_error: string | null;
          last_checked_at: string | null;
          is_enabled: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          label: string;
          url: string;
          interval_minutes?: number;
          last_hash?: string | null;
          last_snippet?: string | null;
          fail_count?: number;
          last_error?: string | null;
          last_checked_at?: string | null;
          is_enabled?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          chat_id?: string;
          label?: string;
          url?: string;
          interval_minutes?: number;
          last_hash?: string | null;
          last_snippet?: string | null;
          fail_count?: number;
          last_error?: string | null;
          last_checked_at?: string | null;
          is_enabled?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      price_monitors: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          label: string;
          url: string;
          currency: string;
          target_price: number | null;
          last_price: number | null;
          interval_minutes: number;
          fail_count: number;
          last_error: string | null;
          last_checked_at: string | null;
          is_enabled: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          label: string;
          url: string;
          currency?: string;
          target_price?: number | null;
          last_price?: number | null;
          interval_minutes?: number;
          fail_count?: number;
          last_error?: string | null;
          last_checked_at?: string | null;
          is_enabled?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          chat_id?: string;
          label?: string;
          url?: string;
          currency?: string;
          target_price?: number | null;
          last_price?: number | null;
          interval_minutes?: number;
          fail_count?: number;
          last_error?: string | null;
          last_checked_at?: string | null;
          is_enabled?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      automation_workflows: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          name: string;
          description: string | null;
          trigger_type: 'manual' | 'schedule_wib' | 'keyword' | 'rss_new' | 'web_changed' | 'price_below' | 'uptime_down';
          trigger_config: Record<string, unknown>;
          steps_json: Array<Record<string, unknown>>;
          status: 'draft' | 'active' | 'paused';
          last_run_at: string | null;
          run_count: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          chat_id: string;
          name: string;
          description?: string | null;
          trigger_type?: 'manual' | 'schedule_wib' | 'keyword' | 'rss_new' | 'web_changed' | 'price_below' | 'uptime_down';
          trigger_config?: Record<string, unknown>;
          steps_json?: Array<Record<string, unknown>>;
          status?: 'draft' | 'active' | 'paused';
          last_run_at?: string | null;
          run_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          chat_id?: string;
          name?: string;
          description?: string | null;
          trigger_type?: 'manual' | 'schedule_wib' | 'keyword' | 'rss_new' | 'web_changed' | 'price_below' | 'uptime_down';
          trigger_config?: Record<string, unknown>;
          steps_json?: Array<Record<string, unknown>>;
          status?: 'draft' | 'active' | 'paused';
          last_run_at?: string | null;
          run_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      workflow_runs: {
        Row: {
          id: string;
          workflow_id: string;
          user_id: string;
          status: 'success' | 'failed' | 'aborted';
          steps_log: Array<Record<string, unknown>>;
          error_message: string | null;
          started_at: string;
          finished_at: string;
        };
        Insert: {
          id?: string;
          workflow_id: string;
          user_id: string;
          status: 'success' | 'failed' | 'aborted';
          steps_log?: Array<Record<string, unknown>>;
          error_message?: string | null;
          started_at?: string;
          finished_at?: string;
        };
        Update: {
          id?: string;
          workflow_id?: string;
          user_id?: string;
          status?: 'success' | 'failed' | 'aborted';
          steps_log?: Array<Record<string, unknown>>;
          error_message?: string | null;
          started_at?: string;
          finished_at?: string;
        };
        Relationships: [];
      };
      agent_runs: {
        Row: {
          id: string;
          user_id: string;
          goal: string;
          status: 'completed' | 'max_steps' | 'failed';
          steps_taken: number;
          trace_json: Array<Record<string, unknown>>;
          final_answer: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          goal: string;
          status: 'completed' | 'max_steps' | 'failed';
          steps_taken?: number;
          trace_json?: Array<Record<string, unknown>>;
          final_answer?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          goal?: string;
          status?: 'completed' | 'max_steps' | 'failed';
          steps_taken?: number;
          trace_json?: Array<Record<string, unknown>>;
          final_answer?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      ai_user_memories: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          fact: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          fact: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          fact?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      ai_personas: {
        Row: {
          id: string;
          short_id: string;
          user_id: string;
          name: string;
          system_prompt: string;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          short_id: string;
          user_id: string;
          name: string;
          system_prompt: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          short_id?: string;
          user_id?: string;
          name?: string;
          system_prompt?: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_xp: {
        Row: {
          user_id: string;
          xp: number;
          level: number;
          total_commands: number;
          last_xp_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          xp?: number;
          level?: number;
          total_commands?: number;
          last_xp_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          xp?: number;
          level?: number;
          total_commands?: number;
          last_xp_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_inventory: {
        Row: {
          id: string;
          user_id: string;
          item_key: string;
          qty: number;
          metadata: Record<string, unknown>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          item_key: string;
          qty?: number;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          item_key?: string;
          qty?: number;
          metadata?: Record<string, unknown>;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_achievements: {
        Row: {
          id: string;
          user_id: string;
          achievement_key: string;
          unlocked_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          achievement_key: string;
          unlocked_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          achievement_key?: string;
          unlocked_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      rpg_profiles: {
        Row: {
          user_id: string;
          hero_class: string;
          hp: number;
          max_hp: number;
          atk: number;
          def: number;
          rpg_level: number;
          rpg_xp: number;
          stamina: number;
          wins: number;
          losses: number;
          last_action_at: string | null;
          last_stamina_regen_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          hero_class: string;
          hp: number;
          max_hp: number;
          atk: number;
          def: number;
          rpg_level?: number;
          rpg_xp?: number;
          stamina?: number;
          wins?: number;
          losses?: number;
          last_action_at?: string | null;
          last_stamina_regen_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          hero_class?: string;
          hp?: number;
          max_hp?: number;
          atk?: number;
          def?: number;
          rpg_level?: number;
          rpg_xp?: number;
          stamina?: number;
          wins?: number;
          losses?: number;
          last_action_at?: string | null;
          last_stamina_regen_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      apply_token_transaction: {
        Args: {
          p_user_id: string;
          p_amount: number;
          p_tx_type: string;
          p_reason: string;
          p_reference_id?: string | null;
          p_metadata?: Record<string, unknown>;
        };
        Returns: {
          wallet_id: string;
          balance: number;
          lifetime_earned: number;
          lifetime_spent: number;
          transaction_id: string;
        }[];
      };
      claim_daily_reward: {
        Args: {
          p_user_id: string;
          p_reward_amount: number;
        };
        Returns: {
          claimed: boolean;
          balance: number;
          next_claim_at: string;
          reward_amount: number;
        }[];
      };
      transfer_tokens: {
        Args: {
          p_from_user_id: string;
          p_to_user_id: string;
          p_amount: number;
          p_reason?: string;
        };
        Returns: {
          from_balance: number;
          to_balance: number;
        }[];
      };
      claim_due_scheduled_tasks: {
        Args: {
          p_limit?: number;
        };
        Returns: Database['public']['Tables']['scheduled_tasks']['Row'][];
      };
      claim_due_uptime_monitors: {
        Args: {
          p_limit?: number;
        };
        Returns: Database['public']['Tables']['uptime_monitors']['Row'][];
      };
      recover_stale_scheduled_tasks: {
        Args: {
          p_stale_before: string;
          p_max_attempts?: number;
        };
        Returns: {
          recovered_pending: number;
          marked_failed: number;
        }[];
      };
    };
  };
}
