import { useMemo, useState } from 'react';
import { Check, Loader2, Search } from 'lucide-react';
import type { ModelInfo } from '../lib/types';
import { haptic } from '../lib/haptics';
import { cn } from '../lib/utils';
import { BottomSheet } from './ui/drawer';

interface ModelDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  models: ModelInfo[];
  loading: boolean;
  currentModel: string | null;
  onSelect: (provider: string, modelId: string) => void;
}

export function ModelDrawer({
  open,
  onOpenChange,
  models,
  loading,
  currentModel,
  onSelect,
}: ModelDrawerProps) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) =>
      `${m.provider}/${m.id} ${m.name || ''}`.toLowerCase().includes(q),
    );
  }, [models, query]);

  const handleOpenChange = (next: boolean) => {
    if (!next) setQuery('');
    onOpenChange(next);
  };

  return (
    <BottomSheet
      open={open}
      onOpenChange={handleOpenChange}
      title="Model"
      subtitle={currentModel || 'Select model for this chat'}
      className="min-h-[55dvh]"
    >
      <div className="space-y-3 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter models..."
            className="w-full rounded-xl border border-border bg-surface py-2 pr-3 pl-9 text-[16px] text-foreground outline-none focus:border-primary"
          />
        </div>

        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : filtered.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No matching models.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {filtered.map((m) => {
              const full = `${m.provider}/${m.id}`;
              const isSelected = currentModel === full;
              return (
                <button
                  key={full}
                  type="button"
                  ref={haptic}
                  onClick={() => {
                    onOpenChange(false);
                    onSelect(m.provider, m.id);
                  }}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left transition-colors active:bg-muted',
                    isSelected ? 'bg-muted' : 'hover:bg-surface',
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-foreground">
                      {m.name || m.id}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {full}
                    </div>
                  </div>
                  {isSelected && <Check className="h-4 w-4 shrink-0 text-primary" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </BottomSheet>
  );
}
