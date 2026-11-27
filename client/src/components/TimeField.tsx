// A time you can simply type ("13:30", "1330", "9"), with a list of suggested
// times under it and the clock face behind the icon for those who prefer it.
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import ClockTimePicker from './ClockTimePicker';
import { BUTTON_ICON } from '../ui/icons';
import { closestOptionIndex, formatDuration, parseTimeInput, stepTime, timeOptions } from './timeInput';
import './TimeField.css';

export interface TimeFieldProps {
  /** "HH:mm", or empty. */
  value: string;
  /** Called with a valid "HH:mm" only: on Enter, on leaving the field, on an arrow key or a pick. */
  onChange: (value: string) => void;
  /** The field's accessible name ("Začátek"). */
  label: string;
  id?: string;
  /**
   * For an end field, the start ("HH:mm"): the suggestions then begin after
   * it and show how long the event would be ("14:30 · 1 h").
   */
  durationFrom?: string;
  /** With `durationFrom`: the suggestions go on past midnight. */
  pastMidnight?: boolean;
  invalid?: boolean;
  className?: string;
}

type Part = 'hours' | 'minutes' | 'all';

const MENU_MAX_HEIGHT = 232;
const MENU_MIN_HEIGHT = 96;
const MENU_GAP = 4;
const MENU_EDGE = 8;

interface Placement {
  up: boolean;
  maxHeight: number;
}

/**
 * Room for the list under (or above) the field, inside whatever clips it:
 * the window, and any scrolling ancestor such as the event form. Only
 * differences between rectangles are used, so app zoom does not matter.
 */
function measureRoom(root: HTMLElement): Placement {
  const field = root.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let el = root.parentElement; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (/auto|scroll|hidden|clip/.test(style.overflowY)) {
      const box = el.getBoundingClientRect();
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
    // Nothing further out clips a fixed element.
    if (style.position === 'fixed') break;
  }
  const below = bottom - field.bottom - MENU_GAP - MENU_EDGE;
  const above = field.top - top - MENU_GAP - MENU_EDGE;
  const up = below < 160 && above > below;
  return { up, maxHeight: Math.max(MENU_MIN_HEIGHT, Math.min(MENU_MAX_HEIGHT, up ? above : below)) };
}

/** Which part of "HH:mm" the caret or selection is in. */
function caretPart(input: HTMLInputElement): Part {
  const { selectionStart, selectionEnd, value } = input;
  const colon = value.indexOf(':');
  if (selectionStart == null || selectionEnd == null || colon < 0) return 'all';
  if (selectionStart === 0 && selectionEnd === value.length) return 'all';
  if (selectionEnd <= colon) return 'hours';
  if (selectionStart > colon) return 'minutes';
  return 'all';
}

const TimeField: React.FC<TimeFieldProps> = ({
  value,
  onChange,
  label,
  id,
  durationFrom,
  pastMidnight = false,
  invalid = false,
  className,
}) => {
  const [draft, setDraft] = useState(value);
  const [seenValue, setSeenValue] = useState(value);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement>({ up: false, maxHeight: MENU_MAX_HEIGHT });
  const [clockOpen, setClockOpen] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // The first click into the field selects everything; its mouseup must not
  // put the caret back.
  const clickedIn = useRef(false);
  // What to select once the new text is in the input.
  const selectAfter = useRef<Part | null>(null);
  const menuId = useId();

  // The value changed from outside (the end follows the start, the form was
  // reopened): show it.
  if (value !== seenValue) {
    setSeenValue(value);
    setDraft(value);
  }

  const options = useMemo(
    () => timeOptions({ from: durationFrom, pastMidnight }),
    [durationFrom, pastMidnight],
  );
  const selectedIndex = options.findIndex((option) => option.value === value);
  const scrollIndex = selectedIndex >= 0 ? selectedIndex : closestOptionIndex(options, value);

  const openMenu = () => {
    if (!options.length || !rootRef.current) return;
    setPlacement(measureRoom(rootRef.current));
    setOpen(true);
  };

  const selectPart = (part: Part) => {
    const input = inputRef.current;
    if (!input || document.activeElement !== input) return;
    if (part === 'hours') input.setSelectionRange(0, 2);
    else if (part === 'minutes') input.setSelectionRange(3, 5);
    else input.select();
  };

  /** Put a text in the input and select it (or the part just stepped). */
  const show = (text: string, select: Part | null) => {
    if (text === draft) {
      if (select) selectPart(select);
      return;
    }
    // Replacing the text drops the selection: it is put back after the render.
    selectAfter.current = select;
    setDraft(text);
  };

  /** Take a time: show it and tell the form. */
  const take = (time: string, select: Part = 'all') => {
    show(time, select);
    if (time !== value) onChange(time);
  };

  /** What is typed becomes the value if it is a time; otherwise the old value comes back. */
  const commit = (select: Part | null) => {
    const parsed = parseTimeInput(draft);
    show(parsed ?? value, select);
    if (parsed != null && parsed !== value) onChange(parsed);
  };

  useLayoutEffect(() => {
    const part = selectAfter.current;
    selectAfter.current = null;
    if (part) selectPart(part);
  }, [draft]);

  // Keep the current time in the middle of the open list. Scrolled by hand:
  // scrollIntoView would move the form behind it as well.
  useLayoutEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const item = menu?.children[scrollIndex] as HTMLElement | undefined;
    if (!menu || !item) return;
    menu.scrollTop = item.offsetTop - (menu.clientHeight - item.offsetHeight) / 2;
  }, [open, scrollIndex, placement]);

  // A tap elsewhere closes the list (a phone does not blur the input for it).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (event.altKey) {
        if (event.key === 'ArrowDown') openMenu();
        else setOpen(false);
        return;
      }
      // Down is later, as in the list under the field.
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const part = caretPart(event.currentTarget);
      const from = parseTimeInput(draft) ?? parseTimeInput(value);
      if (from == null) {
        // An empty field has nothing to step from: an hour after the start, or 9:00.
        take(options.find((option) => option.duration === 60)?.value ?? '09:00');
        return;
      }
      take(stepTime(from, direction, part === 'hours' ? 'hours' : 'minutes'), part);
      return;
    }
    if (event.key === 'Enter') {
      // Enter confirms the time; it does not send the form around the field.
      event.preventDefault();
      commit('all');
      setOpen(false);
      return;
    }
    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      } else if (draft !== value) {
        event.preventDefault();
        event.stopPropagation();
        take(value);
      }
    }
  };

  return (
    <div
      ref={rootRef}
      className={['time-field', invalid ? 'is-invalid' : '', className ?? ''].filter(Boolean).join(' ')}
    >
      <input
        ref={inputRef}
        id={id}
        className="time-field__input"
        type="text"
        inputMode="numeric"
        enterKeyHint="done"
        autoComplete="off"
        spellCheck={false}
        maxLength={12}
        placeholder="hh:mm"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-autocomplete="none"
        aria-activedescendant={open && selectedIndex >= 0 ? `${menuId}-${selectedIndex}` : undefined}
        aria-invalid={invalid || undefined}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => {
          event.currentTarget.select();
          openMenu();
        }}
        onBlur={() => {
          clickedIn.current = false;
          commit(null);
          setOpen(false);
        }}
        onMouseDown={(event) => {
          if (document.activeElement !== event.currentTarget) clickedIn.current = true;
          else if (!open) openMenu();
        }}
        onMouseUp={(event) => {
          if (!clickedIn.current) return;
          clickedIn.current = false;
          event.preventDefault();
          event.currentTarget.select();
        }}
        onKeyDown={handleKeyDown}
      />
      <button
        type="button"
        className="time-field__clock"
        aria-label={`${label}: vybrat na ciferníku`}
        title="Vybrat na ciferníku"
        onClick={() => {
          setOpen(false);
          setClockOpen(true);
        }}
      >
        <Clock {...BUTTON_ICON} />
      </button>

      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="listbox"
          aria-label={`${label}: navržené časy`}
          className={`time-field__menu${placement.up ? ' time-field__menu--up' : ''}`}
          style={{ maxHeight: placement.maxHeight }}
          // The input keeps the focus while the list is clicked or scrolled.
          onMouseDown={(event) => event.preventDefault()}
        >
          {options.map((option, index) => (
            <button
              key={option.value}
              type="button"
              role="option"
              id={`${menuId}-${index}`}
              tabIndex={-1}
              aria-selected={index === selectedIndex}
              className={`time-field__option${index === selectedIndex ? ' is-selected' : ''}`}
              onClick={() => {
                take(option.value);
                setOpen(false);
              }}
            >
              <span>{option.value}</span>
              {option.duration != null && (
                <span className="time-field__duration">{formatDuration(option.duration)}</span>
              )}
            </button>
          ))}
        </div>
      )}

      <ClockTimePicker
        isOpen={clockOpen}
        value={parseTimeInput(draft) ?? value}
        onClose={() => setClockOpen(false)}
        onChange={(time) => take(time)}
      />
    </div>
  );
};

export default TimeField;
