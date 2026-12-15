import { Clock, Plus, Trash2 } from 'lucide-react';
import type { Session } from '../lib/types';
import { cn, formatRelativeTime } from '../lib/utils';
import { haptic } from '../lib/haptics';
import { BottomSheet } from './ui/drawer';

interface SessionsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: Session[];
  activeSessionId: string | null;
  scheduleCount: number;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onOpenSchedules: () => void;
}

export function SessionsDrawer({
  open,
  onOpenChange,
  sessions,
  activeSessionId,
  scheduleCount,
  onSelect,
  onNew,
  onDelete,
  onOpenSchedules,
}: SessionsDrawerProps) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Chats"
      subtitle="Shared NixOS Pi core"
      headerRight={
        <button
          type="button"
          ref={haptic}
          onClick={() => {
            onOpenChange(false);
            onNew();
          }}
          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground active:opacity-85"
        >
          <Plus className="h-4 w-4" />
          New
        </button>
      }
    >
      <div className="flex flex-col gap-1.5 pb-2">
        {sessions.map((s) => {
          const active = s.id === activeSessionId;
          return (
            <div
              key={s.id}
              onClick={() => {
                onOpenChange(false);
                onSelect(s.id);
              }}
              role="button"
              ref={haptic}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  onOpenChange(false);
                  onSelect(s.id);
                }
              }}
              className={cn(
                'group flex items-center gap-3 rounded-2xl px-3.5 py-3 transition-colors active:scale-[0.99]',
                active
                  ? 'bg-muted text-foreground'
                  : 'bg-transparent hover:bg-surface active:bg-surface',
              )}
            >
              <span
                className={cn(
                  'h-2 w-2 shrink-0 rounded-full',
                  s.status === 'working'
                    ? 'animate-pulse bg-primary'
                    : s.status === 'error'
                      ? 'bg-destructive'
                      : active
                        ? 'bg-foreground/60'
                        : 'bg-muted-foreground/30',
                )}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[15px] font-medium">{s.title}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {formatRelativeTime(s.updated_at)}
                  </span>
                </div>
                {s.last_preview && (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {s.last_preview}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Delete chat"
                ref={haptic}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(s.id);
                }}
                className="relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 hover:bg-background hover:text-destructive active:text-destructive"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          );
        })}

        <div className="mt-3 border-t border-border/70 pt-3">
          <button
            type="button"
            ref={haptic}
            onClick={() => {
              onOpenChange(false);
              onOpenSchedules();
            }}
            className="flex w-full items-center justify-between rounded-2xl bg-surface px-4 py-3 text-sm font-medium text-foreground active:bg-muted"
          >
            <span className="flex items-center gap-2.5">
              <Clock className="h-4 w-4 text-primary" />
              Schedules
            </span>
            {scheduleCount > 0 && (
              <span className="rounded-full bg-primary/15 px-2.5 py-0.5 text-xs font-semibold text-primary">
                {scheduleCount}
              </span>
            )}
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
