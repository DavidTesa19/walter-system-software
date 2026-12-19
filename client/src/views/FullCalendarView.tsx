import React, { useState, useEffect, useRef, useCallback } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin from '@fullcalendar/interaction';
import multiMonthPlugin from '@fullcalendar/multimonth';
import rrulePlugin from '@fullcalendar/rrule';
import csLocale from '@fullcalendar/core/locales/cs';
import type { EventInput, EventClickArg, DateSelectArg, EventDropArg, EventContentArg } from '@fullcalendar/core';
import type { DateClickArg, EventResizeDoneArg } from '@fullcalendar/interaction';
import { apiGet, apiPost, apiPut, apiDelete } from '../utils/api';
import './FullCalendarView.css';
import TimeField from '../components/TimeField';
import { endAfterEndChange, endAfterStartChange, rangeMinutes } from '../components/timeInput';
import { CALENDAR_CHANGED_EVENT } from '../jarvis/calendarEvents';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CalendarEvent {
  id: number;
  title: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  color: string | null;
  description: string;
  rrule: any | null;
  duration: string | null;
  extendedProps: Record<string, any>;
}

// Preset event colour options
const EVENT_COLORS = [
  { label: 'Blue', value: '#3b82f6' },
  { label: 'Red', value: '#ef4444' },
  { label: 'Green', value: '#22c55e' },
  { label: 'Purple', value: '#a855f7' },
  { label: 'Orange', value: '#f97316' },
  { label: 'Teal', value: '#14b8a6' },
  { label: 'Pink', value: '#ec4899' },
  { label: 'Yellow', value: '#eab308' },
];

// ---------------------------------------------------------------------------
// Event Modal Component
// ---------------------------------------------------------------------------

interface PreviewData {
  title?: string;
  start?: string | null;
  end?: string | null;
  allDay?: boolean;
  color?: string;
  description?: string;
}

interface EventModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (data: Partial<CalendarEvent>) => void;
  onDelete?: () => void;
  initial?: Partial<CalendarEvent>;
  mode: 'create' | 'edit';
  anchorPos: { x: number; y: number } | null;
  onPreviewUpdate?: (data: PreviewData) => void;
}

/** Compute popover position so it stays within viewport */
const computePopoverPos = (
  anchor: { x: number; y: number },
  popoverEl: HTMLDivElement | null
): React.CSSProperties => {
  const GAP = 12;
  const MARGIN = 16;
  const pw = popoverEl?.offsetWidth ?? 380;
  const ph = popoverEl?.offsetHeight ?? 500;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Try to place to the right of the anchor
  let left = anchor.x + GAP;
  // If it overflows right, place to the left
  if (left + pw + MARGIN > vw) {
    left = anchor.x - pw - GAP;
  }
  // Clamp to left edge
  if (left < MARGIN) left = MARGIN;

  // Vertically: center on anchor, clamp to viewport
  let top = anchor.y - ph / 3;
  if (top + ph + MARGIN > vh) top = vh - ph - MARGIN;
  if (top < MARGIN) top = MARGIN;

  return { position: 'fixed', left, top };
};

const EventModal: React.FC<EventModalProps> = ({ isOpen, onClose, onSave, onDelete, initial, mode, anchorPos, onPreviewUpdate }) => {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endDate, setEndDate] = useState('');
  const [endTime, setEndTime] = useState('');
  const [color, setColor] = useState(initial?.color ?? EVENT_COLORS[0].value);
  const [description, setDescription] = useState(initial?.description ?? '');

  const titleRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [posStyle, setPosStyle] = useState<React.CSSProperties>({});
  // A tap that opened the form is followed by the browser's emulated
  // mousedown on the calendar: that one must not count as "outside".
  const openedAt = useRef(0);

  // Build current preview data from form state
  const buildPreview = useCallback((overrides: Partial<{
    title: string; startDate: string; startTime: string;
    endDate: string; endTime: string;
    color: string; description: string;
  }> = {}): PreviewData => {
    const t = overrides.title ?? title;
    const sd = overrides.startDate ?? startDate;
    const st = overrides.startTime ?? startTime;
    const ed = overrides.endDate ?? endDate;
    const et = overrides.endTime ?? endTime;
    const c = overrides.color ?? color;
    const desc = overrides.description ?? description;

    const start: string | null = sd && st ? `${sd}T${st}` : sd || null;
    const end: string | null = ed && et ? `${ed}T${et}` : null;

    return { title: t || '(Nová událost)', start, end, allDay: false, color: c, description: desc };
  }, [title, startDate, startTime, endDate, endTime, color, description]);

  // Fire preview update on any field change
  const emitPreview = useCallback((overrides: Parameters<typeof buildPreview>[0] = {}) => {
    onPreviewUpdate?.(buildPreview(overrides));
  }, [onPreviewUpdate, buildPreview]);

  // Wrapped setters that also emit preview
  const updateTitle = (v: string) => { setTitle(v); emitPreview({ title: v }); };
  // A one-day event moves with its date; one spanning several days keeps its length.
  const updateDate = (v: string) => {
    if (!v) return;
    let nextEnd = endDate;
    if (!endDate || endDate === startDate) nextEnd = v;
    else if (startDate) {
      const days = Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000);
      const d = new Date(`${v}T12:00`);
      d.setDate(d.getDate() + days);
      nextEnd = formatDateLocal(d);
    }
    setStartDate(v);
    setEndDate(nextEnd);
    emitPreview({ startDate: v, endDate: nextEnd });
  };
  // Moving the start keeps the event's length: the end moves with it.
  const updateStartTime = (v: string) => {
    const end = endAfterStartChange({ startDate, startTime, endDate, endTime }, v);
    setStartTime(v);
    setEndDate(end.endDate);
    setEndTime(end.endTime);
    emitPreview({ startTime: v, endDate: end.endDate, endTime: end.endTime });
  };
  // The form has no end date: the end's day follows from its time.
  const updateEndTime = (v: string) => {
    const end = endAfterEndChange({ startDate, startTime, endDate, endTime }, v);
    setEndDate(end.endDate);
    setEndTime(end.endTime);
    emitPreview({ endDate: end.endDate, endTime: end.endTime });
  };
  const updateColor = (v: string) => { setColor(v); emitPreview({ color: v }); };
  const updateDescription = (v: string) => { setDescription(v); emitPreview({ description: v }); };

  // Outside-click: close only when mousedown is outside the popover
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      if (Date.now() - openedAt.current < 600) return;
      // The time fields' list and clock face are inside the popover, so a
      // click in them is not "outside".
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    // Use mousedown so it fires before any click handlers inside
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;

    openedAt.current = Date.now();
    setTitle(initial?.title ?? '');
    setDescription(initial?.description ?? '');
    setColor(initial?.color ?? EVENT_COLORS[0].value);

    if (initial?.start) {
      // Date-only strings ("2026-02-26") must NOT go through new Date() to avoid timezone shift
      const isDateOnly = typeof initial.start === 'string' && !initial.start.includes('T');
      if (isDateOnly) {
        setStartDate(initial.start as string);
        setStartTime('09:00');
      } else {
        const s = new Date(initial.start);
        setStartDate(formatDateLocal(s));
        setStartTime(formatTimeLocal(s));
      }
    } else {
      setStartDate('');
      setStartTime('');
    }

    if (initial?.end) {
      const isDateOnly = typeof initial.end === 'string' && !initial.end.includes('T');
      if (isDateOnly) {
        // For month view, FullCalendar end is exclusive next day – use start date instead
        setEndDate(typeof initial.start === 'string' && !initial.start.includes('T') ? initial.start as string : initial.end as string);
        setEndTime('10:00');
      } else {
        const e = new Date(initial.end);
        setEndDate(formatDateLocal(e));
        setEndTime(formatTimeLocal(e));
      }
    } else {
      setEndDate('');
      setEndTime('');
    }

    setTimeout(() => titleRef.current?.focus(), 50);
  }, [isOpen, initial]);

  // Position the popover after it renders and we know its size
  useEffect(() => {
    if (!isOpen || !anchorPos) return;
    // Small delay so the DOM has rendered and offsetWidth/Height are available
    const raf = requestAnimationFrame(() => {
      setPosStyle(computePopoverPos(anchorPos, popoverRef.current));
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen, anchorPos]);

  if (!isOpen) return null;

  const length = rangeMinutes({ startDate, startTime, endDate, endTime });
  const endBeforeStart = length != null && length < 0;
  // Shorter than a day (or no end yet): the end's suggestions count from the start.
  const countFromStart = length == null || length < 24 * 60;
  const endOnLaterDay = !!startDate && endDate > startDate;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (endBeforeStart) {
      document.getElementById('fc-event-end')?.focus();
      return;
    }
    const payload: Partial<CalendarEvent> = {
      title: title.trim() || 'Bez názvu',
      allDay: false,
      color,
      description,
      start: startDate && startTime ? `${startDate}T${startTime}` : startDate || null,
      end: endDate && endTime ? `${endDate}T${endTime}` : null,
    };

    onSave(payload);
  };

  return (
    <div style={backdropStyle}>
      <div
        ref={popoverRef}
        style={{ ...popoverStyle, ...posStyle }}
      >
        <h3 style={{ margin: '0 0 16px', fontSize: 18, fontWeight: 700, color: 'var(--color-text)', fontFamily: MODAL_FONT }}>
          {mode === 'create' ? 'Nová událost' : 'Upravit událost'}
        </h3>
        <form onSubmit={handleSubmit}>
          {/* Title */}
          <label style={labelStyle}>Název</label>
          <input
            ref={titleRef}
            style={inputStyle}
            value={title}
            onChange={(e) => updateTitle(e.target.value)}
            placeholder="Název události"
          />

          {/* Date */}
          <label style={labelStyle} htmlFor="fc-event-date">Datum</label>
          <input
            id="fc-event-date"
            type="date"
            required
            style={{ ...inputStyle, cursor: 'pointer' }}
            value={startDate}
            onChange={(e) => updateDate(e.target.value)}
          />

          {/* Start and end time: typed, picked from the list, or set on the clock */}
          <div style={timeRowStyle}>
            <div style={{ minWidth: 0 }}>
              <label style={labelStyle} htmlFor="fc-event-start">Začátek</label>
              <TimeField
                id="fc-event-start"
                label="Začátek"
                value={startTime}
                onChange={updateStartTime}
              />
            </div>
            <div style={{ minWidth: 0 }}>
              <label style={labelStyle} htmlFor="fc-event-end">
                Konec
                {endOnLaterDay && <span style={{ fontWeight: 400 }}> · {formatDayShort(endDate)}</span>}
              </label>
              <TimeField
                id="fc-event-end"
                label="Konec"
                value={endTime}
                onChange={updateEndTime}
                durationFrom={countFromStart && startTime ? startTime : undefined}
                pastMidnight={endOnLaterDay}
                invalid={endBeforeStart}
              />
            </div>
          </div>
          {endBeforeStart && (
            <div role="alert" style={timeErrorStyle}>Konec je dřív než začátek.</div>
          )}

          {/* Description */}
          <label style={labelStyle}>Popis</label>
          <textarea
            style={{ ...inputStyle, resize: 'vertical', minHeight: 60 }}
            value={description}
            onChange={(e) => updateDescription(e.target.value)}
            placeholder="Volitelný popis"
          />

          {/* Color */}
          <label style={labelStyle}>Barva</label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 16 }}>
            {EVENT_COLORS.map((c) => (
              <button
                key={c.value}
                type="button"
                title={c.label}
                onClick={() => updateColor(c.value)}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  border: color === c.value ? '3px solid var(--color-text)' : '2px solid transparent',
                  backgroundColor: c.value,
                  cursor: 'pointer',
                  outline: color === c.value ? '2px solid var(--color-surface)' : 'none',
                }}
              />
            ))}
          </div>

          {/* Actions */}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            {mode === 'edit' && onDelete && (
              <button type="button" style={deleteBtnStyle} onClick={onDelete}>
                Smazat
              </button>
            )}
            <button type="button" style={cancelBtnStyle} onClick={onClose}>
              Zrušit
            </button>
            <button type="submit" style={saveBtnStyle}>
              {mode === 'create' ? 'Vytvořit' : 'Uložit'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');

const formatDateLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const formatTimeLocal = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "2026-10-21" → "st 21. 10.": the end's day, when it is not the start's. */
const formatDayShort = (date: string) => {
  const d = new Date(`${date}T12:00`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' });
};

/** "YYYY-MM-DDTHH:mm" in local time, which the form reads as it is. */
const formatLocalDateTime = (d: Date) => `${formatDateLocal(d)}T${formatTimeLocal(d)}`;

const isTouchEvent = (e: Event | undefined) => !!e && e.type.startsWith('touch');

// ---------------------------------------------------------------------------
// Main Calendar Component
// ---------------------------------------------------------------------------

const PREVIEW_EVENT_ID = '__preview__';

const FullCalendarView: React.FC = () => {
  const calendarRef = useRef<FullCalendar>(null);
  const [events, setEvents] = useState<EventInput[]>([]);
  const [loading, setLoading] = useState(true);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create');
  const [modalInitial, setModalInitial] = useState<Partial<CalendarEvent>>({});
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [anchorPos, setAnchorPos] = useState<{ x: number; y: number } | null>(null);

  // Track the latest mouse position for popover anchoring
  const mousePos = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const handler = (e: MouseEvent) => { mousePos.current = { x: e.clientX, y: e.clientY }; };
    window.addEventListener('mousemove', handler, { passive: true });
    return () => window.removeEventListener('mousemove', handler);
  }, []);

  // Helper: add a temporary preview event to show the selected time block
  const addPreviewEvent = useCallback((start: string, end: string, allDay: boolean) => {
    setEvents((prev) => [
      ...prev.filter((e) => e.id !== PREVIEW_EVENT_ID),
      {
        id: PREVIEW_EVENT_ID,
        title: '(Nová událost)',
        start,
        end,
        allDay,
        display: 'auto',
        backgroundColor: 'rgba(59, 130, 246, 0.35)',
        borderColor: '#3b82f6',
        editable: false,
        extendedProps: { isPreview: true },
      },
    ]);
  }, []);

  // Helper: remove the preview event
  const removePreviewEvent = useCallback(() => {
    setEvents((prev) => prev.filter((e) => e.id !== PREVIEW_EVENT_ID));
  }, []);

  // Close modal helper
  const closeModal = useCallback(() => {
    setModalOpen(false);
    removePreviewEvent();
  }, [removePreviewEvent]);

  // ------- Data fetching -------

  const fetchEvents = useCallback(async () => {
    try {
      setLoading(true);
      const data = await apiGet<CalendarEvent[]>('/api/calendar-events');
      setEvents(
        data.map((ev) => ({
          id: String(ev.id),
          title: ev.title,
          start: ev.start ?? undefined,
          end: ev.end ?? undefined,
          allDay: ev.allDay,
          backgroundColor: ev.color ?? undefined,
          borderColor: ev.color ?? undefined,
          extendedProps: { ...ev.extendedProps, description: ev.description, dbId: ev.id },
        }))
      );
    } catch (err) {
      console.error('Failed to fetch calendar events', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEvents();
  }, [fetchEvents]);

  // Jarvis added, moved or deleted an event (or one was undone): reload.
  useEffect(() => {
    const reload = () => void fetchEvents();
    window.addEventListener(CALENDAR_CHANGED_EVENT, reload);
    return () => window.removeEventListener(CALENDAR_CHANGED_EVENT, reload);
  }, [fetchEvents]);

  // ------- Event handlers -------

  // On a touch screen a long press both selects and "clicks": the second
  // one within a moment of the first is the same gesture.
  const lastCreateOpen = useRef(0);

  const openCreate = useCallback((start: string, end: string, anchor: { x: number; y: number }) => {
    if (Date.now() - lastCreateOpen.current < 600) return;
    lastCreateOpen.current = Date.now();
    setModalMode('create');
    setEditingEventId(null);
    setModalInitial({ start, end, allDay: false });
    setAnchorPos(anchor);
    setModalOpen(true);
    // Add a persistent preview event block
    addPreviewEvent(start, end, false);
  }, [addPreviewEvent]);

  /** Click on empty date / time-range select → create */
  const handleDateSelect = useCallback((selectInfo: DateSelectArg) => {
    // Immediately unselect FC's built-in highlight (we manage our own)
    selectInfo.view.calendar.unselect();
    openCreate(selectInfo.startStr, selectInfo.endStr, { ...mousePos.current });
  }, [openCreate]);

  /** A tap on a touch screen creates at once (selecting needs a long press there). */
  const handleDateClick = useCallback((info: DateClickArg) => {
    if (!isTouchEvent(info.jsEvent)) return; // a mouse click already went through `select`
    const rect = info.dayEl.getBoundingClientRect();
    const anchor = { x: rect.left, y: rect.top };
    if (info.allDay) {
      openCreate(info.dateStr, info.dateStr, anchor);
      return;
    }
    const end = new Date(info.date.getTime() + 60 * 60 * 1000);
    openCreate(formatLocalDateTime(info.date), formatLocalDateTime(end), anchor);
  }, [openCreate]);

  /** The toolbar's "+ Nová událost": today at the next full hour when today is
   *  on screen, else the first day shown at 9:00. One hour long. */
  const handleAddClick = useCallback((_ev: MouseEvent, el: HTMLElement) => {
    const view = calendarRef.current?.getApi().view;
    const now = new Date();
    let start: Date;
    if (view && (now < view.activeStart || now >= view.activeEnd)) {
      start = new Date(view.activeStart);
      start.setHours(9, 0, 0, 0);
    } else {
      start = new Date(now);
      start.setHours(Math.min(Math.max(now.getHours() + 1, 8), 21), 0, 0, 0);
    }
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    const rect = el.getBoundingClientRect();
    lastCreateOpen.current = 0;
    openCreate(formatLocalDateTime(start), formatLocalDateTime(end), { x: rect.left, y: rect.bottom });
  }, [openCreate]);

  /** Click existing event → edit */
  const handleEventClick = useCallback((clickInfo: EventClickArg) => {
    const ev = clickInfo.event;
    // Ignore clicks on the preview event
    if (ev.id === PREVIEW_EVENT_ID) return;
    const dbId = ev.extendedProps.dbId as number;
    // Anchor popover to the event element's position
    const rect = clickInfo.el.getBoundingClientRect();
    setAnchorPos({ x: rect.right, y: rect.top });
    setModalMode('edit');
    setEditingEventId(dbId);
    setModalInitial({
      title: ev.title,
      start: ev.startStr,
      end: ev.endStr || null,
      allDay: ev.allDay,
      color: ev.backgroundColor || null,
      description: (ev.extendedProps.description as string) || '',
    });
    setModalOpen(true);
  }, []);

  /** Drag & drop → update dates */
  const handleEventDrop = useCallback(async (dropInfo: EventDropArg) => {
    const dbId = dropInfo.event.extendedProps.dbId as number;
    try {
      await apiPut(`/api/calendar-events/${dbId}`, {
        start: dropInfo.event.startStr,
        end: dropInfo.event.endStr || null,
        allDay: dropInfo.event.allDay,
      });
    } catch {
      dropInfo.revert();
    }
    fetchEvents();
  }, [fetchEvents]);

  /** Resize → update end */
  const handleEventResize = useCallback(async (resizeInfo: EventResizeDoneArg) => {
    const dbId = resizeInfo.event.extendedProps.dbId as number;
    try {
      await apiPut(`/api/calendar-events/${dbId}`, {
        start: resizeInfo.event.startStr,
        end: resizeInfo.event.endStr || null,
        allDay: resizeInfo.event.allDay,
      });
    } catch {
      resizeInfo.revert();
    }
    fetchEvents();
  }, [fetchEvents]);

  // ------- Modal actions -------

  const handleModalSave = useCallback(async (data: Partial<CalendarEvent>) => {
    try {
      if (modalMode === 'create') {
        await apiPost('/api/calendar-events', data);
      } else if (editingEventId != null) {
        await apiPut(`/api/calendar-events/${editingEventId}`, data);
      }
    } catch (err) {
      console.error('Failed to save event', err);
    }
    closeModal();
    fetchEvents();
  }, [modalMode, editingEventId, fetchEvents, closeModal]);

  const handleModalDelete = useCallback(async () => {
    if (editingEventId == null) return;
    try {
      await apiDelete(`/api/calendar-events/${editingEventId}`);
    } catch (err) {
      console.error('Failed to delete event', err);
    }
    closeModal();
    fetchEvents();
  }, [editingEventId, fetchEvents, closeModal]);

  /** Live-preview form changes on the calendar event block */
  const handlePreviewUpdate = useCallback((data: PreviewData) => {
    const targetId = modalMode === 'edit' && editingEventId != null
      ? String(editingEventId)
      : PREVIEW_EVENT_ID;
    setEvents((prev) =>
      prev.map((ev) => {
        if (ev.id !== targetId) return ev;
        const updated: EventInput = { ...ev };
        if (data.title !== undefined) updated.title = data.title;
        if (data.start !== undefined) updated.start = data.start ?? undefined;
        if (data.end !== undefined) updated.end = data.end ?? undefined;
        if (data.allDay !== undefined) updated.allDay = data.allDay;
        if (data.color !== undefined) {
          updated.backgroundColor = data.color;
          updated.borderColor = data.color;
        }
        if (data.description !== undefined) {
          updated.extendedProps = { ...((ev.extendedProps as Record<string, unknown>) ?? {}), description: data.description };
        }
        return updated;
      })
    );
  }, [modalMode, editingEventId]);

  // ------- Custom event content (shows dot + title + time) -------

  const renderEventContent = (eventContent: EventContentArg) => {
    const { event, timeText, view } = eventContent;
    const desc = event.extendedProps.description as string | undefined;

    // In list view, show description too
    if (view.type === 'listWeek' || view.type === 'listMonth' || view.type === 'listDay') {
      return (
        <div>
          <b>{event.title}</b>
          {desc && <div style={{ fontSize: 12, opacity: 0.75, marginTop: 2 }}>{desc}</div>}
        </div>
      );
    }

    const needsDot = view.type.startsWith('dayGrid') || view.type.startsWith('multiMonth');
    const dotColor = event.backgroundColor || event.borderColor || 'var(--color-primary)';

    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: 12,
        }}
      >
        {needsDot && (
          <span
            aria-hidden="true"
            style={{
              width: 8,
              height: 8,
              borderRadius: 999,
              background: dotColor,
              flex: '0 0 auto',
            }}
          />
        )}
        {timeText && <span style={{ marginRight: 4, fontWeight: 600, flex: '0 0 auto' }}>{timeText}</span>}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{event.title}</span>
      </div>
    );
  };

  // ------- Render -------

  return (
    <div className="fc-wrapper">
      {loading && <div className="fc-loading-bar" />}

      <FullCalendar
        ref={calendarRef}
        plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin, multiMonthPlugin, rrulePlugin]}
        // A month grid has no room for event titles on a phone: start on the list there.
        initialView={window.matchMedia('(max-width: 768px)').matches ? 'listWeek' : 'dayGridMonth'}
        customButtons={{
          addEvent: { text: '+ Nová událost', hint: 'Přidat událost', click: handleAddClick },
        }}
        headerToolbar={{
          left: 'prev,today,next',
          center: 'title',
          right: 'addEvent dayGridMonth,timeGridWeek,timeGridDay,listWeek,multiMonthYear',
        }}
        locale={csLocale}
        buttonText={{
          today: 'Dnes',
          month: 'Měsíc',
          week: 'Týden',
          day: 'Den',
          list: 'Program',
          year: 'Rok',
        }}
        events={events}
        editable={true}
        selectable={true}
        selectMirror={true}
        dayMaxEvents={true}
        weekNumbers={true}
        // "Týd 49": the month view's default ("narrow") ran them together.
        weekNumberFormat={{ week: 'short' }}
        nowIndicator={true}
        navLinks={true}
        eventStartEditable={true}
        eventResizableFromStart={true}
        eventDurationEditable={true}
        select={handleDateSelect}
        dateClick={handleDateClick}
        noEventsContent={() => (
          <div className="fc-empty-program">
            <strong>Na tyto dny nemáte nic naplánováno.</strong>
            <span>Program vypíše vaše události ve zvoleném týdnu, den po dni. Novou přidáte tlačítkem „+ Nová událost“ nebo klepnutím do dne v pohledu Měsíc, Týden či Den.</span>
          </div>
        )}
        eventClick={handleEventClick}
        eventDrop={handleEventDrop}
        eventResize={handleEventResize}
        eventContent={renderEventContent}
        height="100%"
        stickyHeaderDates={true}
        handleWindowResize={true}
        firstDay={1}
        slotMinTime="06:00:00"
        slotMaxTime="22:00:00"
        scrollTime="08:00:00"
        slotDuration="00:30:00"
        snapDuration="00:15:00"
        businessHours={{
          daysOfWeek: [1, 2, 3, 4, 5],
          startTime: '08:00',
          endTime: '18:00',
        }}
        eventTimeFormat={{
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }}
        slotLabelFormat={{
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }}
      />

      <EventModal
        isOpen={modalOpen}
        onClose={closeModal}
        onSave={handleModalSave}
        onDelete={modalMode === 'edit' ? handleModalDelete : undefined}
        initial={modalInitial}
        mode={modalMode}
        anchorPos={anchorPos}
        onPreviewUpdate={handlePreviewUpdate}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Inline Styles (modal only – wrapper styling is in FullCalendarView.css)
// ---------------------------------------------------------------------------

const MODAL_FONT = "'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif";

const backdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 9999,
  pointerEvents: 'none',  // backdrop itself does NOT swallow clicks
};

const popoverStyle: React.CSSProperties = {
  position: 'fixed',
  background: 'var(--color-surface)',
  borderRadius: 12,
  padding: 24,
  // The padding counts in the width, or the form overflows a phone's screen.
  boxSizing: 'border-box',
  width: 380,
  maxWidth: 'calc(95vw / var(--app-zoom, 1))',
  maxHeight: 'calc(85vh / var(--app-zoom, 1))',
  overflow: 'auto',
  boxShadow: 'var(--color-shadow-lg)',
  fontFamily: MODAL_FONT,
  color: 'var(--color-text)',
  zIndex: 10000,
  pointerEvents: 'all',
};

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 13,
  fontWeight: 600,
  marginBottom: 4,
  marginTop: 12,
  color: 'var(--color-text-muted)',
  fontFamily: MODAL_FONT,
};

const inputStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  padding: '8px 12px',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  fontSize: 14,
  outline: 'none',
  boxSizing: 'border-box',
  marginBottom: 4,
  background: 'var(--color-surface-alt)',
  color: 'var(--color-text)',
  fontFamily: MODAL_FONT,
  WebkitTextFillColor: 'var(--color-text)',
};

// Začátek and Konec side by side. The time fields take the size and surface
// of the form's other inputs through TimeField.css's variables.
const timeRowStyle = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: 12,
  marginBottom: 4,
  '--time-field-h': '36px',
  '--time-field-font': '14px',
  '--time-field-bg': 'var(--color-surface-alt)',
} as React.CSSProperties;

const timeErrorStyle: React.CSSProperties = {
  marginTop: 4,
  fontSize: 'var(--ui-text-sm)',
  color: 'var(--color-danger)',
};

const saveBtnStyle: React.CSSProperties = {
  padding: '8px 20px',
  background: 'var(--fill-primary, var(--color-primary))',
  color: 'var(--color-primary-contrast)',
  border: 'none',
  borderRadius: 8,
  cursor: 'pointer',
  fontWeight: 600,
  fontSize: 14,
  fontFamily: MODAL_FONT,
};

const cancelBtnStyle: React.CSSProperties = {
  padding: '8px 20px',
  background: 'var(--color-surface-muted)',
  color: 'var(--color-text)',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  cursor: 'pointer',
  fontWeight: 600,
  fontSize: 14,
  fontFamily: MODAL_FONT,
};

const deleteBtnStyle: React.CSSProperties = {
  padding: '8px 20px',
  background: 'var(--color-danger)',
  color: 'var(--color-danger-contrast)',
  border: 'none',
  borderRadius: 8,
  cursor: 'pointer',
  fontWeight: 600,
  fontSize: 14,
  marginRight: 'auto',
  fontFamily: MODAL_FONT,
};

export default FullCalendarView;
