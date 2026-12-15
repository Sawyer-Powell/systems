import type { ChatMessage, MessageBlock, ToolCall } from './types';

export function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: string; text: string } => Boolean(b && b.type === 'text' && b.text))
    .map((b) => b.text)
    .join('');
}

// The harness appends "[Image: original WxH, displayed at WxH. Multiply ...]" notes to
// user text when it resizes attachments; hide them and don't let them break matching.
export const IMAGE_NOTE_RE = /\s*\[Image: original \d+x\d+, displayed at \d+x\d+\.[^\]]*\]/g;

export function extractUserText(content: unknown): string {
  return extractText(content).replace(IMAGE_NOTE_RE, '').trim();
}

export function extractImages(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((b): b is { type: string; data: string; mimeType?: string } => Boolean(b && b.type === 'image' && b.data))
    .map((b) => `data:${b.mimeType || 'image/png'};base64,${b.data}`);
}

export function extractThinking(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: string; thinking: string } => Boolean(b && b.type === 'thinking' && b.thinking))
    .map((b) => b.thinking)
    .join('\n');
}

export function extractToolCalls(content: unknown): ToolCall[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((b): b is { type: string; id: string; name: string; arguments: unknown } => Boolean(b && b.type === 'toolCall'))
    .map((b) => ({
      id: b.id,
      name: b.name,
      args: b.arguments,
      status: 'done' as const,
      result: '',
      isError: false,
      durationMs: null,
    }));
}

export function extractBlocks(content: unknown): MessageBlock[] {
  if (!Array.isArray(content)) return [];
  const blocks: MessageBlock[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== 'object') continue;
    const b = raw as Record<string, unknown>;
    if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking) {
      blocks.push({ type: 'thinking', text: b.thinking });
    } else if (b.type === 'text' && typeof b.text === 'string' && b.text) {
      blocks.push({ type: 'text', text: b.text });
    } else if (b.type === 'toolCall' && typeof b.id === 'string') {
      blocks.push({ type: 'toolCall', id: b.id });
    }
  }
  return blocks;
}

export function makeAssistantMessage(streaming: boolean, toolCalls: ToolCall[] = [], blocks: MessageBlock[] = []): ChatMessage {
  return {
    id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'assistant',
    text: '',
    thinking: '',
    blocks,
    toolCalls,
    streaming,
  };
}

export function syncDerived(message: ChatMessage): ChatMessage {
  if (!message.blocks) return message;
  const text = message.blocks
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('');
  const thinking = message.blocks
    .filter((b): b is { type: 'thinking'; text: string } => b.type === 'thinking')
    .map((b) => b.text)
    .join('\n');
  return { ...message, text, thinking };
}

export function ensureStreamingAssistant(prev: ChatMessage[]): { next: ChatMessage[]; msg: ChatMessage } {
  const next = [...prev];
  let msg = next[next.length - 1];
  if (!msg || msg.role !== 'assistant' || !msg.streaming) {
    msg = makeAssistantMessage(true);
    next.push(msg);
  } else {
    msg = { ...msg, blocks: [...(msg.blocks || [])], toolCalls: [...(msg.toolCalls || [])] };
    next[next.length - 1] = msg;
  }
  return { next, msg };
}

export function hasVisibleContent(message: ChatMessage): boolean {
  return message.role === 'user' || Boolean(message.text || message.thinking || message.blocks?.length || message.toolCalls?.length);
}

export function normalizeHistory(rawMessages: unknown[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const toolMap = new Map<string, ToolCall>();

  for (let i = 0; i < rawMessages.length; i++) {
    const m = rawMessages[i] as Record<string, unknown> | null;
    if (!m || typeof m.role !== 'string') continue;

    if (m.role === 'toolResult') {
      const tc = toolMap.get(String(m.toolCallId || ''));
      if (tc) {
        tc.result = extractText(m.content);
        tc.isError = Boolean(m.isError);
        tc.status = 'done';
      }
      continue;
    }

    if (m.role === 'user') {
      out.push({
        id: `hist-${i}`,
        role: 'user',
        text: extractUserText(m.content),
        images: extractImages(m.content),
        streaming: false,
      });
    } else if (m.role === 'assistant') {
      const toolCalls = extractToolCalls(m.content);
      for (const tc of toolCalls) toolMap.set(tc.id, tc);
      out.push({
        id: `hist-${i}`,
        role: 'assistant',
        text: extractText(m.content),
        thinking: extractThinking(m.content),
        blocks: extractBlocks(m.content),
        toolCalls,
        streaming: false,
      });
    }
  }
  return out;
}

export function queueText(item: unknown): string {
  if (typeof item === 'string') return item.replace(IMAGE_NOTE_RE, '').trim();
  const o = item as { text?: unknown; content?: unknown } | null;
  if (o && typeof o.text === 'string') return o.text.replace(IMAGE_NOTE_RE, '').trim();
  return extractUserText(o?.content);
}
