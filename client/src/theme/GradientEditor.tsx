// The gradient part of the palette form (Motivy): type, the stops on a bar
// (drag to move, click the bar to add), angle or centre, ready-made
// gradients, and the flat base colour that goes with it. The colour of the
// selected stop is picked in the form's own colour picker underneath.

import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { AlignHorizontalSpaceAround, ArrowLeftRight, ArrowUp, Plus, Trash2, TriangleAlert } from 'lucide-react';
import {
  addStop,
  distributeStops,
  gradientCss,
  MAX_STOPS,
  MIN_STOPS,
  normalizeAngle,
  removeStop,
  reverseStops,
  stopsBarCss,
  updateStop,
  type GradientPreset,
  type GradientSpec,
  type GradientType,
} from './gradients';
import { TAB_ICON } from '../ui/icons';
import './GradientEditor.css';

/** What the colour picker under the editor is changing. */
export type GradientTarget = number | 'base';

interface GradientEditorProps {
  spec: GradientSpec;
  /** The selected stop, or the flat base colour. */
  target: GradientTarget;
  onTarget: (target: GradientTarget) => void;
  /** `selected` says where the selected stop ended up when it moved. */
  onChange: (spec: GradientSpec, selected?: number) => void;
  baseColor: string;
  /** What the base colour is used for in this slot, in a few words. */
  baseHint: string;
  onBaseFromGradient: () => void;
  presets: GradientPreset[];
  warning?: string | null;
  disabled?: boolean;
}

const TYPES: Array<{ type: GradientType; label: string; sample: string }> = [
  { type: 'linear', label: 'Lineární', sample: 'linear-gradient(135deg, currentColor, transparent)' },
  { type: 'radial', label: 'Kruhový', sample: 'radial-gradient(circle at 50% 50%, currentColor, transparent 75%)' },
  { type: 'conic', label: 'Kuželový', sample: 'conic-gradient(from 0deg at 50% 50%, currentColor, transparent)' },
];

const DIRECTIONS = [0, 45, 90, 135, 180, 225, 270, 315];

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Where the pointer is inside an element, 0–100 on both axes. */
const pointIn = (element: HTMLElement, event: { clientX: number; clientY: number }) => {
  const rect = element.getBoundingClientRect();
  return {
    x: clamp(((event.clientX - rect.left) / Math.max(1, rect.width)) * 100, 0, 100),
    y: clamp(((event.clientY - rect.top) / Math.max(1, rect.height)) * 100, 0, 100),
  };
};

export default function GradientEditor({
  spec,
  target,
  onTarget,
  onChange,
  baseColor,
  baseHint,
  onBaseFromGradient,
  presets,
  warning,
  disabled,
}: GradientEditorProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const dialRef = useRef<HTMLDivElement>(null);
  const padRef = useRef<HTMLDivElement>(null);
  // The dragged stop's current index: stops re-sort as one passes another.
  const dragging = useRef<number | null>(null);

  const selected = typeof target === 'number' ? clamp(target, 0, spec.stops.length - 1) : null;
  const selectedStop = selected === null ? null : spec.stops[selected];
  const full = spec.stops.length >= MAX_STOPS;

  // ── Stops ──
  const moveStop = (index: number, position: number) => {
    const next = updateStop(spec, index, { position });
    dragging.current = dragging.current === null ? null : next.index;
    onChange(next.spec, next.index);
  };

  const onHandleDown = (event: ReactPointerEvent<HTMLButtonElement>, index: number) => {
    if (disabled) return;
    event.stopPropagation();
    onTarget(index);
    dragging.current = index;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onHandleMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragging.current === null || !barRef.current) return;
    moveStop(dragging.current, Math.round(pointIn(barRef.current, event).x));
  };

  const endDrag = () => {
    dragging.current = null;
  };

  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (disabled) return;
    const step = event.shiftKey ? 10 : 1;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const next = updateStop(spec, index, {
        position: spec.stops[index].position + (event.key === 'ArrowLeft' ? -step : step),
      });
      onChange(next.spec, next.index);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && spec.stops.length > MIN_STOPS) {
      event.preventDefault();
      onChange(removeStop(spec, index), Math.max(0, index - 1));
    }
  };

  const addAt = (position: number) => {
    const added = addStop(spec, position);
    if (added) onChange(added.spec, added.index);
  };

  const onBarDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || full || !barRef.current) return;
    addAt(Math.round(pointIn(barRef.current, event).x));
  };

  // A new stop goes into the widest gap, so it is easy to grab.
  const addInWidestGap = () => {
    let at = 50;
    let widest = -1;
    for (let index = 1; index < spec.stops.length; index++) {
      const gap = spec.stops[index].position - spec.stops[index - 1].position;
      if (gap > widest) {
        widest = gap;
        at = spec.stops[index - 1].position + gap / 2;
      }
    }
    addAt(at);
  };

  // ── Angle (linear: direction, conic: start) ──
  const angleFromPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dialRef.current) return;
    const rect = dialRef.current.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    if (dx === 0 && dy === 0) return;
    // 0° points up and grows clockwise, as in CSS.
    const raw = (Math.atan2(dx, -dy) * 180) / Math.PI;
    const snapped = event.shiftKey ? raw : Math.round(raw / 5) * 5;
    onChange({ ...spec, angle: normalizeAngle(snapped) });
  };

  // ── Centre (radial and conic) ──
  const centreFromPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!padRef.current) return;
    const point = pointIn(padRef.current, event);
    onChange({ ...spec, x: Math.round(point.x), y: Math.round(point.y) });
  };

  const hasAngle = spec.type !== 'radial';
  const hasCentre = spec.type !== 'linear';

  const numberInput = (
    label: string,
    value: number,
    max: number,
    unit: string,
    apply: (value: number) => void
  ) => (
    <label className="gradient-editor__number">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        max={max}
        step={1}
        value={Math.round(value)}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (event.target.value !== '' && Number.isFinite(next)) apply(next);
        }}
        disabled={disabled}
        aria-label={label}
      />
      <em>{unit}</em>
    </label>
  );

  return (
    <div className="gradient-editor">
      <div className="gradient-editor__types" role="radiogroup" aria-label="Typ přechodu">
        {TYPES.map((item) => (
          <button
            key={item.type}
            type="button"
            role="radio"
            aria-checked={spec.type === item.type}
            className={`gradient-editor__type${spec.type === item.type ? ' is-active' : ''}`}
            onClick={() => onChange({ ...spec, type: item.type })}
            disabled={disabled}
          >
            <span className="gradient-editor__type-sample" style={{ backgroundImage: item.sample }} aria-hidden="true" />
            {item.label}
          </button>
        ))}
      </div>

      <div className="gradient-editor__stage">
        {/* The gradient as it will be painted. For a radial or conic one the
            box is also where its centre is set. */}
        <div
          ref={padRef}
          className={`gradient-editor__preview${hasCentre ? ' is-pad' : ''}`}
          onPointerDown={(event) => {
            if (!hasCentre || disabled) return;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            centreFromPointer(event);
          }}
          onPointerMove={(event) => {
            if (hasCentre && !disabled && event.buttons === 1) centreFromPointer(event);
          }}
          title={hasCentre ? 'Tažením posunete střed přechodu' : undefined}
        >
          <span className="gradient-editor__preview-fill" style={{ background: gradientCss(spec) }} />
          {hasCentre ? (
            <span className="gradient-editor__centre" style={{ left: `${spec.x}%`, top: `${spec.y}%` }} aria-hidden="true" />
          ) : null}
        </div>

        <div className="gradient-editor__geometry">
          {hasAngle ? (
            <div className="gradient-editor__angle">
              <div
                ref={dialRef}
                className="gradient-editor__dial"
                role="slider"
                tabIndex={disabled ? -1 : 0}
                aria-label={spec.type === 'conic' ? 'Počáteční úhel' : 'Směr přechodu'}
                aria-valuemin={0}
                aria-valuemax={359}
                aria-valuenow={spec.angle}
                onPointerDown={(event) => {
                  if (disabled) return;
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  angleFromPointer(event);
                }}
                onPointerMove={(event) => {
                  if (!disabled && event.buttons === 1) angleFromPointer(event);
                }}
                onKeyDown={(event) => {
                  if (disabled) return;
                  const step = event.shiftKey ? 15 : 1;
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    onChange({ ...spec, angle: normalizeAngle(spec.angle - step) });
                  } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    onChange({ ...spec, angle: normalizeAngle(spec.angle + step) });
                  }
                }}
              >
                <span className="gradient-editor__dial-hand" style={{ transform: `rotate(${spec.angle}deg)` }} />
              </div>
              <div className="gradient-editor__angle-side">
                {numberInput(spec.type === 'conic' ? 'Začátek' : 'Úhel', spec.angle, 359, '°', (value) =>
                  onChange({ ...spec, angle: normalizeAngle(value) })
                )}
                <div className="gradient-editor__directions" aria-label="Rychlá volba směru">
                  {DIRECTIONS.map((angle) => (
                    <button
                      key={angle}
                      type="button"
                      className={spec.angle === angle ? 'is-active' : ''}
                      onClick={() => onChange({ ...spec, angle })}
                      disabled={disabled}
                      title={`${angle}°`}
                      aria-label={`${angle} stupňů`}
                    >
                      <ArrowUp size={12} strokeWidth={2.25} style={{ transform: `rotate(${angle}deg)` }} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          {spec.type === 'radial' ? (
            <div className="gradient-editor__shape" role="radiogroup" aria-label="Tvar">
              {(['circle', 'ellipse'] as const).map((shape) => (
                <button
                  key={shape}
                  type="button"
                  role="radio"
                  aria-checked={spec.shape === shape}
                  className={spec.shape === shape ? 'is-active' : ''}
                  onClick={() => onChange({ ...spec, shape })}
                  disabled={disabled}
                >
                  {shape === 'circle' ? 'Kruh' : 'Elipsa'}
                </button>
              ))}
            </div>
          ) : null}

          {hasCentre ? (
            <div className="gradient-editor__centre-inputs">
              {numberInput('Střed X', spec.x, 100, '%', (value) => onChange({ ...spec, x: clamp(value, 0, 100) }))}
              {numberInput('Střed Y', spec.y, 100, '%', (value) => onChange({ ...spec, y: clamp(value, 0, 100) }))}
            </div>
          ) : null}
        </div>
      </div>

      <div className="gradient-editor__stops">
        <div className="gradient-editor__stops-head">
          <span>
            Barvy přechodu <em>{spec.stops.length} z {MAX_STOPS}</em>
          </span>
          <div className="gradient-editor__tools">
            <button type="button" onClick={addInWidestGap} disabled={disabled || full} title="Přidat barvu" aria-label="Přidat barvu">
              <Plus {...TAB_ICON} />
            </button>
            <button type="button" onClick={() => onChange(reverseStops(spec), selected === null ? undefined : spec.stops.length - 1 - selected)} disabled={disabled} title="Obrátit pořadí barev" aria-label="Obrátit pořadí barev">
              <ArrowLeftRight {...TAB_ICON} />
            </button>
            <button type="button" onClick={() => onChange(distributeStops(spec), selected ?? undefined)} disabled={disabled} title="Rozmístit rovnoměrně" aria-label="Rozmístit barvy rovnoměrně">
              <AlignHorizontalSpaceAround {...TAB_ICON} />
            </button>
          </div>
        </div>

        <div
          ref={barRef}
          className={`gradient-editor__bar${full ? ' is-full' : ''}`}
          onPointerDown={onBarDown}
          title={full ? undefined : 'Kliknutím přidáte barvu'}
        >
          <span className="gradient-editor__bar-fill" style={{ background: stopsBarCss(spec) }} />
          {spec.stops.map((stop, index) => (
            <button
              key={index}
              type="button"
              className={`gradient-editor__handle${selected === index ? ' is-selected' : ''}`}
              style={{ left: `${stop.position}%`, '--stop-color': stop.color } as CSSProperties}
              onPointerDown={(event) => onHandleDown(event, index)}
              onPointerMove={onHandleMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onKeyDown={(event) => onHandleKey(event, index)}
              onClick={() => onTarget(index)}
              disabled={disabled}
              aria-label={`Barva ${index + 1} na ${Math.round(stop.position)} %`}
              aria-pressed={selected === index}
            />
          ))}
        </div>

        <div className="gradient-editor__stop-row">
          {selectedStop && selected !== null ? (
            <>
              <span className="gradient-editor__chip is-active">
                <i style={{ background: selectedStop.color }} aria-hidden="true" />
                Barva {selected + 1}
              </span>
              {numberInput('Pozice', selectedStop.position, 100, '%', (value) => {
                const next = updateStop(spec, selected, { position: value });
                onChange(next.spec, next.index);
              })}
              <button
                type="button"
                className="gradient-editor__remove"
                onClick={() => onChange(removeStop(spec, selected), Math.max(0, selected - 1))}
                disabled={disabled || spec.stops.length <= MIN_STOPS}
                title={spec.stops.length <= MIN_STOPS ? 'Přechod potřebuje aspoň dvě barvy' : 'Odebrat tuto barvu'}
                aria-label="Odebrat tuto barvu"
              >
                <Trash2 {...TAB_ICON} />
              </button>
            </>
          ) : (
            <span className="gradient-editor__hint">Vyberte barvu na liště, nebo kliknutím do lišty přidejte novou.</span>
          )}
        </div>
      </div>

      {presets.length > 0 ? (
        <div className="gradient-editor__presets">
          <span className="gradient-editor__label">Hotové přechody</span>
          <div className="gradient-editor__preset-list">
            {presets.map((item) => (
              <button
                key={item.name}
                type="button"
                className="gradient-editor__preset"
                onClick={() => onChange({ ...item.spec, stops: item.spec.stops.map((stop) => ({ ...stop })) }, 0)}
                disabled={disabled}
                title={item.name}
                aria-label={`Použít přechod ${item.name}`}
              >
                <span style={{ background: gradientCss(item.spec) }} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="gradient-editor__base">
        <button
          type="button"
          className={`gradient-editor__chip${target === 'base' ? ' is-active' : ''}`}
          onClick={() => onTarget('base')}
          disabled={disabled}
          aria-pressed={target === 'base'}
          title="Upravit základní barvu"
        >
          <i style={{ background: baseColor }} aria-hidden="true" />
          Základní barva
        </button>
        <button type="button" className="gradient-editor__link" onClick={onBaseFromGradient} disabled={disabled}>
          Vzít ze středu přechodu
        </button>
        <p>{baseHint}</p>
      </div>

      {warning ? (
        <div className="gradient-editor__warning" role="status">
          <TriangleAlert {...TAB_ICON} />
          <span>{warning}</span>
        </div>
      ) : null}
    </div>
  );
}
