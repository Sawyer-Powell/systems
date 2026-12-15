import { useState, type FormEvent } from 'react';
import { AlarmClock, Repeat, Trash2 } from 'lucide-react';
import { cancelSchedule, createSchedule } from '../lib/api';
import type { Schedule } from '../lib/types';
import { cn } from '../lib/utils';
import { BottomSheet } from './ui/drawer';

interface SchedulesDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  schedules: Schedule[];
  activeSessionId: string | null;
  onRefresh: () => Promise<void>;
}

function fmtNext(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function SchedulesDrawer({
  open,
  onOpenChange,
  schedules,
  activeSessionId,
  onRefresh,
}: SchedulesDrawerProps) {
  const [kind, setKind] = useState<'once' | 'cron'>('once');
  const [delayMinutes, setDelayMinutes] = useState('10');
  const [cronExpr, setCronExpr] = useState('0 9 * * *');
  const [label, setLabel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) return;
    setSubmitting(true);
    setError('');
    try {
      await createSchedule({
        kind,
        session_id: activeSessionId,
        delay_seconds: kind === 'once' ? Math.max(5, Number(delayMinutes || 1) * 60) : undefined,
        cron_expr: kind === 'cron' ? cronExpr.trim() : undefined,
        label: label.trim() || undefined,
        prompt: prompt.trim(),
        notify: true,
      });
      setLabel('');
      setPrompt('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create schedule');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(id: string) {
    try {
      await cancelSchedule(id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel schedule');
    }
  }

  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Schedules"
      subtitle="Wakeups & recurring cron jobs"
    >
      <div className="space-y-4 pb-2">
        {error && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3 rounded-2xl bg-surface p-3.5">
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-background/70 p-1">
            <button
              type="button"
              onClick={() => setKind('once')}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors',
                kind === 'once'
                  ? 'border border-border/60 bg-surface-elevated text-foreground shadow-xs'
                  : 'text-muted-foreground',
              )}
            >
              <AlarmClock className="h-3.5 w-3.5" />
              One-shot
            </button>
            <button
              type="button"
              onClick={() => setKind('cron')}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors',
                kind === 'cron'
                  ? 'border border-border/60 bg-surface-elevated text-foreground shadow-xs'
                  : 'text-muted-foreground',
              )}
            >
              <Repeat className="h-3.5 w-3.5" />
              Cron
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {kind === 'once' ? (
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">Wake in (minutes)</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={delayMinutes}
                  onChange={(e) => setDelayMinutes(e.target.value)}
                  className="w-full rounded-xl border border-border bg-background px-3 py-2 text-[16px] text-foreground outline-none focus:border-primary"
                />
              </label>
            ) : (
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">Cron expression</span>
                <input
                  type="text"
                  placeholder="0 9 * * *"
                  value={cronExpr}
                  onChange={(e) => setCronExpr(e.target.value)}
                  className="w-full rounded-xl border border-border bg-background px-3 py-2 font-mono text-[16px] text-foreground outline-none focus:border-primary"
                />
              </label>
            )}
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">Label (optional)</span>
              <input
                type="text"
                placeholder="Morning check"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-[16px] text-foreground outline-none focus:border-primary"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">Prompt</span>
            <textarea
              rows={2}
              placeholder="What should Pi do when it wakes up?"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-[16px] text-foreground outline-none focus:border-primary"
            />
          </label>

          <button
            type="submit"
            disabled={submitting || !prompt.trim()}
            className="w-full rounded-xl bg-primary py-2.5 text-sm font-medium text-primary-foreground transition-opacity active:opacity-85 disabled:opacity-40"
          >
            {submitting ? 'Scheduling...' : 'Add schedule'}
          </button>
        </form>

        <div className="space-y-2">
          <div className="px-1 text-xs font-medium text-muted-foreground uppercase tracking-wider">
            Active ({schedules.length})
          </div>

          {schedules.length === 0 ? (
            <p className="rounded-2xl bg-surface/60 py-6 text-center text-sm text-muted-foreground">
              No active schedules yet.
            </p>
          ) : (
            <div className="space-y-2">
              {schedules.map((s) => (
                <div
                  key={s.id}
                  className="flex items-start gap-2 rounded-2xl bg-surface p-3.5"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{s.label}</span>
                      <span className="rounded-full bg-primary/15 px-2 py-0.5 font-mono text-[11px] font-medium text-primary">
                        {s.kind === 'cron' ? s.cron_expr : 'once'}
                      </span>
                    </div>
                    <p className="line-clamp-2 text-xs text-muted-foreground">{s.prompt}</p>
                    <p className="text-[11px] text-muted-foreground/80">
                      Next: {fmtNext(s.next_run_at)} · Runs: {s.run_count}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Cancel schedule"
                    onClick={() => handleCancel(s.id)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-destructive active:text-destructive"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </BottomSheet>
  );
}
