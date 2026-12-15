/**
 * Haptics.
 *
 * iOS has no navigator.vibrate. Safari 17.4+ plays a haptic tick when an
 * `<input type="checkbox" switch>` is toggled by a *trusted* tap, and programmatic
 * label.click() calls do not count. So, like the `ios-haptics` library, we overlay a
 * transparent <label> (wired to a hidden switch) on the element being tapped: the user's real
 * tap lands on the label, toggles the switch (haptic), and the click still bubbles to the
 * element's own onClick.
 *
 * Use `ref={haptic}` on any tappable element. Elements containing their own interactive
 * children need those children positioned above the overlay (e.g. `relative z-10`).
 * Android/Chromium use navigator.vibrate instead.
 */

function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function enabled(): boolean {
  try {
    return localStorage.getItem('pi-web-haptics') !== 'off';
  } catch {
    return true;
  }
}

/** Ref callback: makes taps on this element produce a haptic tick. */
export function haptic(el: HTMLElement | null): void {
  if (!el || typeof window === 'undefined') return;

  if (!isIOS()) {
    if (el.dataset.hapticBound) return;
    el.dataset.hapticBound = '1';
    el.addEventListener('click', () => {
      if (enabled() && 'vibrate' in navigator) navigator.vibrate(8);
    });
    return;
  }

  if (el.querySelector(':scope > [data-haptic-trigger]')) return;

  const label = document.createElement('label');
  label.setAttribute('data-haptic-trigger', '');
  label.setAttribute('aria-hidden', 'true');
  Object.assign(label.style, { position: 'absolute', inset: '0', touchAction: 'manipulation' });
  label.style.setProperty('-webkit-tap-highlight-color', 'transparent');

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  Object.assign(input.style, { position: 'absolute', width: '1px', height: '1px', margin: '0', visibility: 'hidden' });
  // The synthetic click the label forwards to the input must not reach the element's onClick twice.
  input.addEventListener('click', (e) => e.stopPropagation());
  label.append(input);

  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  el.insertAdjacentElement('beforeend', label);
}

/** Programmatic patterns: only effective where navigator.vibrate exists (Android). */
function vibrate(pattern: number | number[]) {
  if (enabled() && typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate(pattern);
}

export const haptics = {
  selection: () => vibrate(8),
  light: () => vibrate(12),
  success: () => vibrate([10, 40, 14]),
  warning: () => vibrate([20, 40, 20, 40, 26]),
};
