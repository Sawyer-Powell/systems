import { useEffect, type RefObject } from 'react';

function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

let safeAreaProbeEl: HTMLDivElement | null = null;

function readSafeAreaBottom(): number {
  if (typeof document === 'undefined') return 0;
  if (!safeAreaProbeEl) {
    safeAreaProbeEl = document.createElement('div');
    safeAreaProbeEl.style.cssText =
      'position:fixed;left:0;bottom:0;width:0;height:0;padding-bottom:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none;';
    document.body.appendChild(safeAreaProbeEl);
  }
  return parseFloat(getComputedStyle(safeAreaProbeEl).paddingBottom) || 0;
}

function nudgeFieldOffscreen(field: HTMLElement) {
  const vv = window.visualViewport;
  const distance = Math.ceil((vv?.height ?? window.innerHeight) + 200);
  field.style.transform = `translateY(-${distance}px)`;
  requestAnimationFrame(() => {
    field.style.transform = '';
  });
}

interface KeyboardLiftRefs {
  rootRef: RefObject<HTMLElement | null>;
  footerRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  pinnedToBottomRef: RefObject<boolean>;
  programmaticScrollRef: RefObject<boolean>;
  lastScrollTopRef: RefObject<number>;
}

/**
 * iOS keyboard handling for the chat shell.
 *
 * iOS keeps the layout viewport full height and only shrinks the visual viewport when the keyboard
 * opens, and WebKit scrolls/pans the page to reveal the focused field. We (1) stop that pan by
 * nudging the field offscreen while it takes focus, (2) measure the covered height, and (3) ride
 * the footer and the chat on compositor transforms timed like the native keyboard, committing
 * layout (padding + scrollTop) exactly once at a moment where it is visually identical.
 */
export function useKeyboardLift({
  rootRef,
  footerRef,
  scrollRef,
  textareaRef,
  pinnedToBottomRef,
  programmaticScrollRef,
  lastScrollTopRef,
}: KeyboardLiftRefs): void {
  useEffect(() => {
    let frame = 0;
    let bakedInset = 0; // keyboard inset the layout (main padding) currently reflects
    let wantedInset = 0; // latest measured keyboard inset
    let stepTimer = 0;
    const KB_TIMING = 'cubic-bezier(0.38, 0.7, 0.125, 1)';

    const markProgrammaticScroll = (mainEl: HTMLElement) => {
      programmaticScrollRef.current = true;
      lastScrollTopRef.current = mainEl.scrollTop;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          programmaticScrollRef.current = false;
          lastScrollTopRef.current = mainEl.scrollTop;
        }),
      );
    };

    // Everything that moves during the keyboard animation is a compositor
    // transform (footer + chat). Layout (padding/scrollTop) changes exactly once,
    // at an instant where the result is visually identical:
    //  - opening: animate transforms first, commit layout after they finish
    //  - closing: commit layout first, with a compensating transform, then animate to rest
    const runKeyboardStep = () => {
      if (stepTimer) return;
      const rootEl = rootRef.current;
      const footerEl = footerRef.current;
      const mainEl = scrollRef.current;
      if (!rootEl || !footerEl || !mainEl) return;
      const next = wantedInset;
      if (Math.abs(next - bakedInset) < 0.5) return;

      const safe = readSafeAreaBottom();
      const fromLift = Math.max(safe, bakedInset);
      const toLift = Math.max(safe, next);
      const delta = toLift - fromLift;
      if (Math.abs(delta) < 0.5) {
        rootEl.style.setProperty('--kb-inset', `${next}px`);
        bakedInset = next;
        return;
      }

      const opening = delta > 0;
      const duration = opening ? 250 : 200;
      const ease = `transform ${duration}ms ${KB_TIMING}`;

      footerEl.style.willChange = 'transform';
      mainEl.style.willChange = 'transform';
      footerEl.style.transition = ease;
      footerEl.style.transform = `translateY(${-toLift}px)`;

      if (opening) {
        mainEl.style.transition = ease;
        mainEl.style.transform = `translateY(${-delta}px)`;
      } else {
        const before = mainEl.scrollTop;
        rootEl.style.setProperty('--kb-inset', `${next}px`);
        mainEl.scrollTop = Math.max(0, before + delta);
        const shift = before - mainEl.scrollTop;
        markProgrammaticScroll(mainEl);
        mainEl.style.transition = 'none';
        mainEl.style.transform = `translateY(${-shift}px)`;
        void mainEl.offsetHeight;
        mainEl.style.transition = ease;
        mainEl.style.transform = 'translateY(0px)';
      }

      stepTimer = window.setTimeout(() => {
        stepTimer = 0;
        if (opening) {
          const before = mainEl.scrollTop;
          mainEl.style.transition = 'none';
          mainEl.style.transform = '';
          rootEl.style.setProperty('--kb-inset', `${next}px`);
          mainEl.scrollTop = before + delta;
          markProgrammaticScroll(mainEl);
        }
        mainEl.style.transition = '';
        mainEl.style.willChange = '';
        footerEl.style.willChange = '';
        bakedInset = next;
        runKeyboardStep();
      }, duration + 30);
    };

    const syncViewport = () => {
      frame = 0;
      const vv = window.visualViewport;
      if (!vv) return;
      // iOS keeps the layout viewport full height and shrinks only the visual
      // viewport for the keyboard.
      const rootEl = rootRef.current;
      if (!rootEl) return;
      const layoutHeight = Math.round(window.innerHeight);
      const covered = Math.max(0, layoutHeight - Math.round(vv.height) - Math.round(vv.offsetTop));
      const active = document.activeElement;
      const typing = active === textareaRef.current;
      const isKb = typing && vv.scale <= 1.01 && covered > 80;
      wantedInset = isKb ? covered : 0;
      runKeyboardStep();
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };

    const scheduleViewportSync = () => {
      if (!frame) frame = requestAnimationFrame(syncViewport);
    };

    let touchStartY = 0;
    let touchMoved = false;
    const handleTouchStart = (event: TouchEvent) => {
      touchStartY = event.touches[0]?.clientY ?? 0;
      touchMoved = false;
    };
    const handleTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY ?? touchStartY;
      if (Math.abs(y - touchStartY) > 10) touchMoved = true;
    };
    const handleTouchEnd = (event: TouchEvent) => {
      if (!isIOSDevice() || touchMoved) return;
      const field = event.target instanceof Element ? event.target.closest('textarea') : null;
      if (!field || field !== textareaRef.current || field === document.activeElement) return;
      // Prevent WebKit's scroll-into-view on focus from panning the whole app.
      // Move the field offscreen for the focus call, then restore it next frame.
      event.preventDefault();
      nudgeFieldOffscreen(field);
      field.focus({ preventScroll: true });
      scheduleViewportSync();
    };
    const handleFocusCapture = (event: FocusEvent) => {
      if (!isIOSDevice()) return;
      const field = event.target;
      if (field instanceof HTMLElement && field === textareaRef.current) {
        nudgeFieldOffscreen(field);
      }
    };

    syncViewport();
    window.visualViewport?.addEventListener('resize', scheduleViewportSync);
    window.visualViewport?.addEventListener('scroll', scheduleViewportSync);
    document.addEventListener('focusin', scheduleViewportSync);
    document.addEventListener('focusout', scheduleViewportSync);
    document.addEventListener('touchstart', handleTouchStart, { passive: true, capture: true });
    document.addEventListener('touchmove', handleTouchMove, { passive: true, capture: true });
    document.addEventListener('touchend', handleTouchEnd, { passive: false, capture: true });
    document.addEventListener('focus', handleFocusCapture, true);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (stepTimer) window.clearTimeout(stepTimer);
      window.visualViewport?.removeEventListener('resize', scheduleViewportSync);
      window.visualViewport?.removeEventListener('scroll', scheduleViewportSync);
      document.removeEventListener('focusin', scheduleViewportSync);
      document.removeEventListener('focusout', scheduleViewportSync);
      document.removeEventListener('touchstart', handleTouchStart, { capture: true });
      document.removeEventListener('touchmove', handleTouchMove, { capture: true });
      document.removeEventListener('touchend', handleTouchEnd, { capture: true });
      document.removeEventListener('focus', handleFocusCapture, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
