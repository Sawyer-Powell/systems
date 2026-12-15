export interface Session {
  id: string;
  title: string;
  cwd: string;
  session_file: string;
  model: string | null;
  thinking_level: string | null;
  status: 'idle' | 'working' | 'error';
  last_preview: string;
  created_at: number;
  updated_at: number;
  live?: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
  status: 'running' | 'done';
  result: string;
  isError: boolean;
  durationMs?: number | null;
}

export type MessageBlock =
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'toolCall'; id: string };

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  images?: string[];
  thinking?: string;
  blocks?: MessageBlock[];
  toolCalls?: ToolCall[];
  streaming?: boolean;
  optimistic?: boolean;
}

export interface Schedule {
  id: string;
  session_id: string | null;
  kind: 'once' | 'cron';
  cron_expr: string | null;
  next_run_at: number;
  last_run_at: number | null;
  run_count: number;
  prompt: string;
  label: string;
  notify: number;
  enabled: number;
  created_at: number;
}

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
}

export interface ImageAttachment {
  id: string;
  dataUrl: string;
  mimeType: string;
}

export interface QueuedItem {
  id: string;
  text: string;
  images: number;
  kind: 'steering' | 'followUp';
  /** Added locally before the server confirmed it via queue_update. */
  local?: boolean;
  at?: number;
}
