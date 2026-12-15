import { useMemo, useState } from 'react';
import { Brain, Check, ChevronRight, Loader2, XCircle } from 'lucide-react';
import type { ChatMessage, MessageBlock, ToolCall } from '../lib/types';
import { haptic, haptics } from '../lib/haptics';
import { renderMarkdown } from '../lib/markdown';
import { cn } from '../lib/utils';

function formatToolArgs(args: unknown): string {
  if (!args) return '';
  if (typeof args === 'string') return args;
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

function ThinkingBlock({ thinking }: { thinking: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-surface/70">
      <button
        type="button"
        ref={haptic}
        onClick={() => {
          haptics.selection();
          setOpen((v) => !v);
        }}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-muted-foreground active:bg-muted/60"
      >
        <Brain className="h-3.5 w-3.5 shrink-0 opacity-80" />
        <span>Thinking</span>
        <ChevronRight
          className={cn(
            'ml-auto h-3.5 w-3.5 shrink-0 opacity-60 transition-transform duration-150',
            open && 'rotate-90',
          )}
        />
      </button>
      {open && (
        <pre className="max-h-56 overflow-auto border-t border-border/60 bg-background/60 px-3 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">
          {thinking}
        </pre>
      )}
    </div>
  );
}

function ToolCallRow({ tc }: { tc: ToolCall }) {
  const [open, setOpen] = useState(false);
  const formattedArgs = useMemo(() => formatToolArgs(tc.args), [tc.args]);

  return (
    <div
      className={cn(
        'overflow-hidden rounded-xl border bg-surface/70',
        tc.isError ? 'border-destructive/40 bg-destructive/5' : 'border-border/70',
      )}
    >
      <button
        type="button"
        ref={haptic}
        onClick={() => {
          haptics.selection();
          setOpen((v) => !v);
        }}
        className="flex w-full items-center gap-2 px-3 py-2 text-left active:bg-muted/60"
      >
        {tc.status === 'running' ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
        ) : tc.isError ? (
          <XCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
        )}
        <span className="truncate font-mono text-[12.5px] font-medium text-foreground">
          {tc.name}
        </span>
        {tc.durationMs != null && (
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground">
            {tc.durationMs >= 1000
              ? `${(tc.durationMs / 1000).toFixed(1)}s`
              : `${Math.round(tc.durationMs)}ms`}
          </span>
        )}
        <ChevronRight
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150',
            tc.durationMs == null && 'ml-auto',
            open && 'rotate-90',
          )}
        />
      </button>
      {open && (
        <div className="space-y-2 border-t border-border/60 bg-background/60 px-3 py-2.5">
          {formattedArgs && (
            <div>
              <div className="mb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                Input
              </div>
              <pre className="max-h-48 overflow-auto rounded-lg bg-surface px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-foreground/90">
                {formattedArgs}
              </pre>
            </div>
          )}
          {tc.result && (
            <div>
              <div className="mb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                Output
              </div>
              <pre className="max-h-56 overflow-auto rounded-lg bg-surface px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-foreground/90">
                {tc.result}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MarkdownBlock({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return (
    <div
      className="prose-pi"
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function getMessageBlocks(message: ChatMessage): MessageBlock[] {
  if (message.blocks && message.blocks.length > 0) return message.blocks;
  const blocks: MessageBlock[] = [];
  if (message.thinking) blocks.push({ type: 'thinking', text: message.thinking });
  for (const tc of message.toolCalls || []) blocks.push({ type: 'toolCall', id: tc.id });
  if (message.text) blocks.push({ type: 'text', text: message.text });
  return blocks;
}

export function MessageItem({ message }: { message: ChatMessage }) {
  const blocks = useMemo(() => getMessageBlocks(message), [message]);
  const toolCallsById = useMemo(
    () => new Map((message.toolCalls || []).map((tc) => [tc.id, tc])),
    [message.toolCalls],
  );

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[84%] rounded-[20px] rounded-br-[6px] bg-user-bubble px-3.5 py-2 text-user-bubble-foreground shadow-xs">
          {message.images && message.images.length > 0 && (
            <div className={cn('flex flex-wrap gap-1.5', message.text && 'mb-1.5')}>
              {message.images.map((src, i) => (
                <img
                  key={i}
                  src={src}
                  alt=""
                  className="max-h-48 max-w-[min(68vw,260px)] rounded-xl object-cover"
                />
              ))}
            </div>
          )}
          {message.text && (
            <div className="text-[15px] leading-snug whitespace-pre-wrap break-words">
              {message.text}
            </div>
          )}
        </div>
      </div>
    );
  }

  const hasText = blocks.some((b) => b.type === 'text' && b.text);

  return (
    <div className="flex flex-col gap-1.5">
      {blocks.map((block, i) => {
        if (block.type === 'thinking') {
          return block.text ? <ThinkingBlock key={`thinking-${i}`} thinking={block.text} /> : null;
        }
        if (block.type === 'toolCall') {
          const tc = toolCallsById.get(block.id);
          return tc ? <ToolCallRow key={tc.id} tc={tc} /> : null;
        }
        return block.text ? <MarkdownBlock key={`text-${i}`} text={block.text} /> : null;
      })}

      {message.streaming && !hasText && (
        <div className="min-w-0 px-0.5 text-foreground">
          <div className="inline-flex items-center gap-2 rounded-full bg-surface px-3.5 py-2 text-xs text-muted-foreground">
            <span className="flex gap-1">
              <span className="animate-dot-1 h-1.5 w-1.5 rounded-full bg-primary" />
              <span className="animate-dot-2 h-1.5 w-1.5 rounded-full bg-primary" />
              <span className="animate-dot-3 h-1.5 w-1.5 rounded-full bg-primary" />
            </span>
            <span>Thinking</span>
          </div>
        </div>
      )}
    </div>
  );
}
