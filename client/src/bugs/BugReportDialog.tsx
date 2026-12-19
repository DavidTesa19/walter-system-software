// "Nahlásit chybu": what is wrong, how bad, and pictures of it. Screenshots
// come from Ctrl+V, a dropped or chosen file, or a capture of the screen; the
// description can be dictated. The date and time, the screen it was sent from
// and the author are filled in by themselves.
//
// With `report` the same form edits a report that was already sent ("Upravit"
// in Hlášení chyb): its text and severity, and its screenshots. A screenshot
// taken off an existing report is only marked; it is deleted when the changes
// are saved, and can be put back until then.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mic, Square, Undo2, X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { formatSize, namePastedImage, shrinkImage } from '../jarvis/attachmentFiles';
import { TAB_ICON } from '../ui/icons';
import type { BugReport, BugScreenshot, BugSeverity } from './bugsApi';
import { MAX_SCREENSHOTS, SEVERITIES, bugsApi, canCaptureScreen, captureScreen, formatDateTime, notifyBugsChanged } from './bugsApi';
import { insertDictation, titleFromDictation } from './dictation';
import { useDictation } from './useDictation';
import './Bugs.css';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const TITLE_MAX = 300;
const DESCRIPTION_MAX = 10000;

/** A phone or tablet: no Ctrl+V and nothing to drag from, so the hint says
 *  how a screenshot gets in there instead. */
const isTouchScreen = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(hover: none) and (pointer: coarse)').matches;

interface NewReportProps {
  report?: undefined;
  viewId: string;
  viewLabel: string;
  onClose: () => void;
  /** Shown after sending, to jump to Hlášení chyb. */
  onShowReports?: () => void;
}

interface EditReportProps {
  /** The report being edited. */
  report: BugReport;
  onClose: () => void;
  /** The report as saved (the list also reloads by itself). */
  onSaved?: (report: BugReport) => void;
}

type BugReportDialogProps = NewReportProps | EditReportProps;

type Shot = { key: string; file: File; url: string };
/** A screenshot the edited report already has. */
type KeptShot = BugScreenshot & { removed: boolean };

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Pulses while recording; its ring grows with the microphone's loudness. */
const DictationDot: React.FC<{ levelRef: { current: number } }> = ({ levelRef }) => {
  const dotRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // A timer writing one CSS variable: no re-render, and it runs in a hidden tab.
    const timer = window.setInterval(() => dotRef.current?.style.setProperty('--level', levelRef.current.toFixed(2)), 80);
    return () => window.clearInterval(timer);
  }, [levelRef]);
  return <span ref={dotRef} className="bug-dictation-dot" aria-hidden="true" />;
};

const BugReportDialog: React.FC<BugReportDialogProps> = (props) => {
  const { onClose } = props;
  const editing = props.report ?? null;
  const { user } = useAuth();
  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [severity, setSeverity] = useState<BugSeverity>(editing?.severity ?? 'medium');
  const [shots, setShots] = useState<Shot[]>([]);
  const [kept, setKept] = useState<KeptShot[]>(() => (editing?.screenshots ?? []).map((shot) => ({ ...shot, removed: false })));
  const [keptUrls, setKeptUrls] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sent, setSent] = useState<BugReport | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  // The moment the dialog opened is when the problem was seen.
  const openedAt = useMemo(() => new Date().toISOString(), []);
  const shotsRef = useRef(shots);
  shotsRef.current = shots;
  const shotCount = kept.filter((shot) => !shot.removed).length + shots.length;
  const shotCountRef = useRef(shotCount);
  shotCountRef.current = shotCount;

  // Dictation reads the form as it is when the text arrives, not as it was
  // when the recording started.
  const titleValueRef = useRef(title);
  titleValueRef.current = title;
  const descriptionValueRef = useRef(description);
  descriptionValueRef.current = description;
  // Where the caret last stood in the description; null until it has been
  // there, and dictated text then goes to the end.
  const caretRef = useRef<number | null>(null);
  const pendingCaretRef = useRef<number | null>(null);

  const onDictated = useCallback((spoken: string) => {
    const next = insertDictation(descriptionValueRef.current, spoken, caretRef.current, DESCRIPTION_MAX);
    setDescription(next.value);
    if (caretRef.current !== null) caretRef.current = next.caret;
    pendingCaretRef.current = next.caret;
    // An empty title takes the first sentence of what was said.
    if (!titleValueRef.current.trim()) setTitle(titleFromDictation(spoken));
  }, []);
  const dictation = useDictation(onDictated);
  const dictating = dictation.state !== 'idle';

  // After dictated text lands: the caret behind it, and the end kept in sight.
  useLayoutEffect(() => {
    const caret = pendingCaretRef.current;
    const field = descriptionRef.current;
    if (caret === null || !field) return;
    pendingCaretRef.current = null;
    if (document.activeElement === field) field.setSelectionRange(caret, caret);
    if (caret >= field.value.length) field.scrollTop = field.scrollHeight;
  }, [description]);

  useEffect(() => {
    titleRef.current?.focus();
    return () => shotsRef.current.forEach((shot) => URL.revokeObjectURL(shot.url));
  }, []);

  // The edited report's own pictures, fetched with the user's token.
  const reportId = editing?.id ?? null;
  const keptIds = (editing?.screenshots ?? []).map((shot) => shot.id).join(',');
  useEffect(() => {
    if (reportId === null || !keptIds) return undefined;
    let cancelled = false;
    const created: string[] = [];
    keptIds.split(',').map(Number).forEach((shotId) => {
      bugsApi
        .screenshot(reportId, shotId)
        .then((blob) => {
          if (cancelled) return;
          const url = URL.createObjectURL(blob);
          created.push(url);
          setKeptUrls((current) => ({ ...current, [shotId]: url }));
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      created.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [reportId, keptIds]);

  const addFiles = async (files: File[]) => {
    const images = files.filter((file) => IMAGE_TYPES.includes(file.type));
    if (images.length < files.length) setError('Přiložit jde jen obrázky (PNG, JPEG, WebP, GIF).');
    const room = MAX_SCREENSHOTS - shotCountRef.current;
    if (images.length > room) setError(`Přiložit jde nejvýše ${MAX_SCREENSHOTS} snímků.`);
    const accepted = await Promise.all(images.slice(0, Math.max(0, room)).map((file) => shrinkImage(namePastedImage(file))));
    setShots((current) => [
      ...current,
      ...accepted.map((file) => ({ key: `${Date.now()}-${Math.random()}`, file, url: URL.createObjectURL(file) })),
    ]);
  };

  // Ctrl+V anywhere in the dialog adds a pasted screenshot.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (!files.length) return;
      event.preventDefault();
      void addFiles(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const removeShot = (key: string) =>
    setShots((current) => {
      const shot = current.find((item) => item.key === key);
      if (shot) URL.revokeObjectURL(shot.url);
      return current.filter((item) => item.key !== key);
    });

  // Marks one of the report's own pictures for removal, or puts it back.
  const toggleKept = (id: number) =>
    setKept((current) => current.map((shot) => (shot.id === id ? { ...shot, removed: !shot.removed } : shot)));

  const capture = async () => {
    setError(null);
    // The dialog steps aside, so the picture shows the app, not this form.
    setCapturing(true);
    try {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      const file = await captureScreen();
      await addFiles([file]);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'NotAllowedError')) {
        setError(err instanceof Error ? err.message : 'Snímek se nepodařilo pořídit.');
      }
    } finally {
      setCapturing(false);
    }
  };

  const toggleDictation = () => {
    if (dictation.state === 'recording') dictation.stop();
    else if (dictation.state === 'idle') void dictation.start();
  };

  // Saves an edit in steps (text, removed pictures, new pictures). A step that
  // went through is not repeated when a later one fails and the user saves again.
  const saveEdit = async (report: BugReport, onSaved?: (saved: BugReport) => void) => {
    setBusy(true);
    setError(null);
    let latest: BugReport | null = null;
    try {
      const content = { title: title.trim(), description: description.trim(), severity };
      if (content.title !== report.title || content.description !== (report.description ?? '') || content.severity !== report.severity) {
        latest = await bugsApi.update(report.id, content);
      }
      for (const shot of kept.filter((item) => item.removed)) {
        latest = await bugsApi.removeScreenshot(report.id, shot.id);
        setKept((current) => current.filter((item) => item.id !== shot.id));
      }
      if (shots.length > 0) latest = await bugsApi.addScreenshots(report.id, shots.map((shot) => shot.file));
      onSaved?.(latest ?? report);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Změny se nepodařilo uložit.');
    } finally {
      setBusy(false);
      if (latest) notifyBugsChanged();
    }
  };

  const submit = async () => {
    if (dictating) {
      setError('Nejdřív ukončete diktování, ať se nadiktovaný text neztratí.');
      return;
    }
    if (!title.trim()) {
      setError('Napište stručně, co nefunguje.');
      titleRef.current?.focus();
      return;
    }
    if (props.report) {
      await saveEdit(props.report, props.onSaved);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const report = await bugsApi.create({
        title: title.trim(),
        description: description.trim(),
        severity,
        viewId: props.viewId,
        viewLabel: props.viewLabel,
        screenshots: shots.map((shot) => shot.file),
      });
      setSent(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hlášení se nepodařilo odeslat.');
    } finally {
      setBusy(false);
    }
  };

  const heading = editing ? `Upravit hlášení #${editing.id}` : sent ? 'Děkujeme, chyba je nahlášená' : 'Nahlásit chybu';
  const context = props.report
    ? `Nahlášeno ${formatDateTime(props.report.createdAt)} · ${props.report.viewLabel ?? '—'} · ${props.report.reporterName ?? '—'}`
    : `${formatDateTime(openedAt)} · ${props.viewLabel} · ${user?.username ?? ''}`;
  const onShowReports = props.report ? undefined : props.onShowReports;
  const removedCount = kept.filter((shot) => shot.removed).length;
  const full = shotCount >= MAX_SCREENSHOTS;

  return createPortal(
    <div className={`bug-dialog-backdrop${capturing ? ' is-capturing' : ''}`} onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="bug-dialog" role="dialog" aria-modal="true" aria-labelledby="bug-dialog-title">
        <header className="bug-dialog-header">
          <div>
            <h2 id="bug-dialog-title">{heading}</h2>
            <p className="bug-dialog-context">{context}</p>
          </div>
          <button type="button" className="bug-icon-btn" onClick={onClose} disabled={busy} aria-label="Zavřít">×</button>
        </header>

        {sent ? (
          <div className="bug-dialog-body bug-dialog-sent">
            <div className="bug-sent-mark" aria-hidden="true">✓</div>
            <p>
              Hlášení <strong>#{sent.id}</strong> „{sent.title}“ je uložené
              {sent.screenshots.length > 0 ? ` i se ${sent.screenshots.length === 1 ? 'snímkem' : `${sent.screenshots.length} snímky`}` : ''}.
            </p>
            <div className="bug-dialog-footer">
              {onShowReports && (
                <button type="button" className="bug-btn bug-btn--ghost" onClick={() => { onShowReports(); onClose(); }}>
                  Zobrazit hlášení
                </button>
              )}
              <button type="button" className="bug-btn bug-btn--primary" onClick={onClose}>Zavřít</button>
            </div>
          </div>
        ) : (
          <form
            className="bug-dialog-body"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="bug-field">
              <span>Co nefunguje? *</span>
              <input
                ref={titleRef}
                className="bug-input"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Např. Po uložení se v tabulce nezobrazí nový klient"
                maxLength={TITLE_MAX}
              />
            </label>

            {/* Not a <label> around the field: a click on its text would press the microphone button. */}
            <div className="bug-field">
              <div className="bug-field-head">
                <label className="bug-field-label" htmlFor="bug-description">Popis</label>
                {dictation.mode && (
                  <button
                    type="button"
                    className={`bug-dictate-btn${dictation.state === 'recording' ? ' is-recording' : ''}`}
                    onClick={toggleDictation}
                    disabled={busy || dictation.state === 'starting' || dictation.state === 'transcribing'}
                    aria-pressed={dictation.state === 'recording'}
                    title={dictation.state === 'recording' ? 'Ukončit nahrávání a přepsat do popisu' : 'Nadiktovat popis hlasem'}
                  >
                    {dictation.state === 'recording' ? <Square {...TAB_ICON} /> : <Mic {...TAB_ICON} />}
                    {dictation.state === 'recording' ? 'Ukončit' : 'Diktovat'}
                  </button>
                )}
              </div>
              <textarea
                id="bug-description"
                ref={descriptionRef}
                className="bug-input bug-textarea"
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                  caretRef.current = event.target.selectionEnd;
                }}
                onSelect={(event) => {
                  caretRef.current = event.currentTarget.selectionEnd;
                }}
                placeholder={'Co jste dělali, co se stalo a co jste čekali, že se stane.\nKroky, jak chybu zopakovat, hodně pomůžou.'}
                rows={4}
                maxLength={DESCRIPTION_MAX}
              />
              {dictating && (
                <div className={`bug-dictation-status${dictation.state === 'recording' ? ' is-recording' : ''}`} role="status" aria-live="polite">
                  {dictation.state === 'starting' && <span>Zapínám mikrofon…</span>}
                  {dictation.state === 'recording' && (
                    <>
                      <DictationDot levelRef={dictation.levelRef} />
                      <span>Nahrávám… klikněte pro ukončení</span>
                      <span className="bug-dictation-time">{clock(dictation.elapsed)}</span>
                    </>
                  )}
                  {dictation.state === 'transcribing' && <span>Přepisuji…</span>}
                  {dictation.interim && <span className="bug-dictation-interim">{dictation.interim}</span>}
                </div>
              )}
              {dictation.error && <div className="bug-error" role="alert">{dictation.error}</div>}
            </div>

            <div className="bug-field">
              <span>Závažnost</span>
              <div className="bug-severity-picker" role="radiogroup" aria-label="Závažnost">
                {SEVERITIES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={severity === item.id}
                    className={`bug-severity-option bug-severity--${item.id}${severity === item.id ? ' is-active' : ''}`}
                    onClick={() => setSeverity(item.id)}
                    title={item.hint}
                  >
                    <span className="bug-severity-dot" aria-hidden="true" />
                    {item.label}
                  </button>
                ))}
              </div>
              <small className="bug-hint">{SEVERITIES.find((item) => item.id === severity)?.hint}</small>
            </div>

            <div className="bug-field">
              <span>Snímky obrazovky ({shotCount}/{MAX_SCREENSHOTS})</span>
              <div
                className={`bug-dropzone${dragging ? ' is-dragging' : ''}`}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes('Files')) return;
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  void addFiles(Array.from(event.dataTransfer.files));
                }}
              >
                {kept.length + shots.length > 0 && (
                  <div className="bug-shots">
                    {kept.map((shot) => (
                      <figure key={`kept-${shot.id}`} className={`bug-shot${shot.removed ? ' is-removed' : ''}`}>
                        {keptUrls[shot.id] ? <img src={keptUrls[shot.id]} alt={shot.filename} /> : <div className="bug-shot-loading">Načítám…</div>}
                        <figcaption>{shot.removed ? 'Odebere se' : formatSize(shot.sizeBytes)}</figcaption>
                        <button
                          type="button"
                          className="bug-shot-remove"
                          onClick={() => toggleKept(shot.id)}
                          // Putting one back must not pass the maximum.
                          disabled={shot.removed && full}
                          aria-label={shot.removed ? `Vrátit ${shot.filename}` : `Odebrat ${shot.filename}`}
                          title={shot.removed ? 'Vrátit snímek' : 'Odebrat snímek (smaže se po uložení změn)'}
                        >
                          {shot.removed ? <Undo2 {...TAB_ICON} /> : <X {...TAB_ICON} />}
                        </button>
                      </figure>
                    ))}
                    {shots.map((shot) => (
                      <figure key={shot.key} className="bug-shot">
                        <img src={shot.url} alt={shot.file.name} />
                        <figcaption>{formatSize(shot.file.size)}</figcaption>
                        <button type="button" className="bug-shot-remove" onClick={() => removeShot(shot.key)} aria-label={`Odebrat ${shot.file.name}`} title="Odebrat snímek">
                          <X {...TAB_ICON} />
                        </button>
                      </figure>
                    ))}
                  </div>
                )}
                {removedCount > 0 && (
                  <span className="bug-hint">
                    {removedCount === 1 ? 'Odebraný snímek se smaže' : 'Odebrané snímky se smažou'} až po uložení změn.
                  </span>
                )}
                <div className="bug-dropzone-actions">
                  {/* Only where the browser can do it: on a phone the button
                      only ever answered with an error. */}
                  {canCaptureScreen() && (
                    <button type="button" className="bug-btn bug-btn--ghost" onClick={() => void capture()} disabled={full}>
                      Vyfotit obrazovku
                    </button>
                  )}
                  <button type="button" className="bug-btn bug-btn--ghost" onClick={() => fileInputRef.current?.click()} disabled={full}>
                    Vybrat soubor
                  </button>
                  <span className="bug-hint">
                    {isTouchScreen
                      ? 'Snímek pořiďte tlačítky telefonu a vyberte ho jako soubor.'
                      : 'nebo vložte Ctrl+V / přetáhněte sem'}
                  </span>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={IMAGE_TYPES.join(',')}
                  multiple
                  hidden
                  onChange={(event) => {
                    void addFiles(Array.from(event.target.files ?? []));
                    event.target.value = '';
                  }}
                />
              </div>
            </div>

            {error && <div className="bug-error" role="alert">{error}</div>}

            <div className="bug-dialog-footer">
              <button type="button" className="bug-btn bug-btn--ghost" onClick={onClose} disabled={busy}>Zrušit</button>
              <button type="submit" className="bug-btn bug-btn--primary" disabled={busy || dictating} title={dictating ? 'Nejdřív ukončete diktování' : undefined}>
                {editing ? (busy ? 'Ukládám…' : 'Uložit změny') : busy ? 'Odesílám…' : 'Odeslat hlášení'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
};

export default BugReportDialog;
