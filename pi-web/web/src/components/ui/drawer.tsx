import type { ReactNode } from 'react';
import { Drawer as VaulDrawer } from 'vaul';
import { cn } from '../../lib/utils';

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  headerRight?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function BottomSheet({
  open,
  onOpenChange,
  title,
  subtitle,
  headerRight,
  children,
  className,
}: SheetProps) {
  return (
    <VaulDrawer.Root open={open} onOpenChange={onOpenChange} noBodyStyles>
      <VaulDrawer.Portal>
        <VaulDrawer.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]" />
        <VaulDrawer.Content
          onCloseAutoFocus={(e) => e.preventDefault()}
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[86dvh] w-full max-w-xl flex-col rounded-t-[24px] border-t border-border bg-surface-elevated text-foreground shadow-2xl outline-none pb-safe',
            className,
          )}
        >
          <div className="flex justify-center pt-2.5 pb-1.5">
            <div className="h-1 w-9 rounded-full bg-muted-foreground/30" />
          </div>
          <div className="flex items-center justify-between gap-3 border-b border-border/70 px-5 pb-3 pt-1">
            <div className="min-w-0">
              <VaulDrawer.Title className="truncate text-[17px] font-semibold tracking-tight">
                {title}
              </VaulDrawer.Title>
              {subtitle && (
                <VaulDrawer.Description className="truncate text-xs text-muted-foreground">
                  {subtitle}
                </VaulDrawer.Description>
              )}
            </div>
            {headerRight}
          </div>
          <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3">
            {children}
          </div>
        </VaulDrawer.Content>
      </VaulDrawer.Portal>
    </VaulDrawer.Root>
  );
}
