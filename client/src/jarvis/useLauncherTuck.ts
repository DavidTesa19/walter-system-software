import { useEffect, useState } from 'react';

/**
 * Phones: the Jarvis launcher steps aside while the page is scrolled down and
 * comes back on the first scroll up, as the floating buttons of phone apps do.
 * Without it the button sat for good on whatever was in the bottom-right
 * corner: the last card of a list, a field of the profile, a form's button.
 *
 * Any scrolling element counts (a table's rows, a screen, the profile panel),
 * caught in the capture phase since scroll events do not bubble. Sideways
 * scrolls and jitters of a few pixels are ignored. A new screen (`resetKey`)
 * brings the launcher back.
 */
export function useLauncherTuck(enabled: boolean, resetKey: unknown): boolean {
  const [tucked, setTucked] = useState(false);

  useEffect(() => {
    setTucked(false);
  }, [resetKey]);

  useEffect(() => {
    if (!enabled) {
      setTucked(false);
      return undefined;
    }
    const lastTop = new WeakMap<Element, number>();
    const onScroll = (event: Event) => {
      const element = event.target instanceof Element ? event.target : document.scrollingElement;
      if (!element) return;
      const top = element.scrollTop;
      const previous = lastTop.get(element);
      lastTop.set(element, top);
      if (previous === undefined) return;
      const delta = top - previous;
      if (delta > 6 && top > 24) setTucked(true);
      else if (delta < -6 || top <= 0) setTucked(false);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, [enabled]);

  return tucked;
}
