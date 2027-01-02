import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crosshair, Hand, X } from 'lucide-react';
import { BUTTON_ICON } from '../ui/icons';
import { describePick, elementText, pickableAt, type UiPicked } from './uiInventory';
import './ElementPicker.css';

interface Hover {
  chain: Element[];
  /** How many steps out from the smallest element (the ↑ key). */
  level: number;
  picked: UiPicked;
  rect: { top: number; left: number; width: number; height: number };
}

const hoverOf = (chain: Element[], level: number): Hover | null => {
  const picked = describePick(chain, level);
  if (!picked) return null;
  const { top, left, width, height } = chain[level].getBoundingClientRect();
  return { chain, level, picked, rect: { top, left, width, height } };
};

// Everything a click sets off; the app must not react while one is a choice.
const SWALLOWED = ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'] as const;
const isOwn = (event: Event) => event.target instanceof Element && event.target.closest('.ui-picker') !== null;

// Pointing at a part of the app for Jarvis ("tohle tlačítko udělej zelené").
// The element under the mouse is framed and named; a click chooses it instead
// of using it. "Procházet" lets the app work normally, to get to another
// screen or open a dialog first. Scrolling works all the time.
export default function ElementPicker({ onPick, onCancel }: { onPick: (picked: UiPicked) => void; onCancel: () => void }) {
  const [browsing, setBrowsing] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const hoverRef = useRef(hover);
  hoverRef.current = hover;
  const handlers = useRef({ onPick, onCancel });
  handlers.current = { onPick, onCancel };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        handlers.current.onCancel();
        return;
      }
      const current = hoverRef.current;
      if (browsing || !current) return;
      const step = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
      if (step) {
        event.preventDefault();
        event.stopPropagation();
        const next = current.chain[current.level + step] ? hoverOf(current.chain, current.level + step) : null;
        if (next) setHover(next);
      } else if (event.key === 'Enter' && !isOwn(event)) {
        event.preventDefault();
        event.stopPropagation();
        handlers.current.onPick(current.picked);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [browsing]);

  useEffect(() => {
    if (browsing) return undefined;
    setHover(null);
    const root = document.documentElement;
    root.classList.add('ui-picking');
    let start: { x: number; y: number } | null = null;

    const point = (event: PointerEvent) => {
      const chain = pickableAt(event.clientX, event.clientY);
      const current = hoverRef.current;
      if (chain.length && current?.chain[0] === chain[0]) return current;
      const next = chain.length ? hoverOf(chain, 0) : null;
      hoverRef.current = next;
      setHover(next);
      return next;
    };
    const onMove = (event: PointerEvent) => {
      if (isOwn(event)) setHover(null);
      else if (event.pointerType !== 'touch') point(event);
    };
    const swallow = (event: Event) => {
      if (isOwn(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'pointerdown') start = { x: (event as PointerEvent).clientX, y: (event as PointerEvent).clientY };
    };
    const onUp = (event: PointerEvent) => {
      if (isOwn(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const from = start;
      start = null;
      // A finger that moved was scrolling.
      if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 10 || event.button > 0) return;
      const chosen = point(event);
      if (chosen) handlers.current.onPick(chosen.picked);
    };
    const onScroll = () => setHover(null);

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    for (const type of SWALLOWED) window.addEventListener(type, swallow, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      root.classList.remove('ui-picking');
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('scroll', onScroll, true);
      for (const type of SWALLOWED) window.removeEventListener(type, swallow, true);
      // The click that follows the choosing pointerup must not reach the app.
      const last = (event: Event) => {
        if (isOwn(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      window.addEventListener('click', last, true);
      window.setTimeout(() => window.removeEventListener('click', last, true), 350);
    };
  }, [browsing]);

  return createPortal(
    <div className="ui-picker">
      {!browsing && hover && (
        <div className="ui-picker__frame" style={hover.rect}>
          <span className={`ui-picker__name${hover.rect.top < 34 ? ' ui-picker__name--below' : ''}`}>{elementText(hover.picked.element)}</span>
        </div>
      )}
      <div className="ui-picker__bar" role="toolbar" aria-label="Výběr prvku pro Jarvise">
        <span className="ui-picker__hint">
          {browsing ? (
            <>Najděte v aplikaci místo, kde prvek je.</>
          ) : (
            <>
              <strong>Klikněte na prvek, který chcete změnit</strong>
              <small>šipka nahoru vybere větší celek</small>
            </>
          )}
        </span>
        <button type="button" className={`ui-picker__button${browsing ? ' ui-picker__button--main' : ''}`} onClick={() => setBrowsing((value) => !value)}>
          {browsing ? <Crosshair {...BUTTON_ICON} /> : <Hand {...BUTTON_ICON} />}
          {browsing ? 'Vybrat prvek' : 'Procházet'}
        </button>
        <button type="button" className="ui-picker__button ui-picker__button--close" onClick={onCancel} title="Zrušit (Esc)" aria-label="Zrušit výběr">
          <X {...BUTTON_ICON} />
        </button>
      </div>
    </div>,
    document.body
  );
}
