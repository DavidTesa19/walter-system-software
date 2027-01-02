import { Crosshair, Eye, Palette, Undo2, X } from 'lucide-react';
import { gradientCss, isGradientSlot, normalizeGradients } from '../theme/gradients';
import type { PaletteColors } from '../theme/ThemeContext';
import { TAB_ICON } from '../ui/icons';
import type { JarvisLookCard, JarvisPaletteCard, JarvisStyleCard, LookDecision } from './jarvisApi';
import './LookCard.css';

export type LookAction = 'try' | 'save' | 'discard' | 'undo';

interface CardProps {
  decision?: LookDecision;
  busy: boolean;
  disabled: boolean;
  onAction: (action: LookAction) => void;
}

const COLOR_NAMES: Array<[keyof PaletteColors, string]> = [
  ['primary', 'Primární barva'],
  ['accent', 'Akcent'],
  ['background', 'Pozadí'],
  ['surface', 'Povrch'],
  ['text', 'Text'],
  ['muted', 'Doplňkový text'],
  ['border', 'Rámečky'],
];

const Dot = ({ paint }: { paint: string }) => <span className="jarvis-look__dot" style={{ background: paint }} aria-hidden="true" />;

const familyOf = (stack: string | undefined) => (stack ?? '').split(',')[0].trim().replace(/^['"]|['"]$/g, '');

const PALETTE_BADGE: Record<JarvisPaletteCard['action'], string> = {
  create: 'Nová paleta',
  update: 'Úprava palety',
  use: 'Jiná paleta',
};

const STATUS_TEXT: Record<LookDecision['status'], string> = {
  saved: 'Uloženo a používá se',
  discarded: 'Zahozeno',
  undone: 'Vráceno zpět',
  changed: 'Nevráceno',
  failed: 'Nepodařilo se',
};

function Status({ decision }: { decision?: LookDecision }) {
  if (!decision) return null;
  return (
    <span className={`jarvis-proposal-status jarvis-look-status--${decision.status}`}>
      {STATUS_TEXT[decision.status]}
      {decision.error ? ` – ${decision.error}` : ''}
    </span>
  );
}

// A palette Jarvis put together. It is on the whole app as a try-out until
// the user saves it or throws it away.
function PaletteCard({ card, trying, decision, busy, disabled, onAction }: CardProps & { card: JarvisPaletteCard; trying: boolean }) {
  const { palette } = card;
  const gradients = normalizeGradients(palette.gradients);
  const fonts = [...new Set([familyOf(palette.typography?.heading), familyOf(palette.typography?.body)].filter(Boolean))];
  const open = !decision || decision.status === 'undone' || decision.status === 'discarded';
  return (
    <div className={`jarvis-look${trying ? ' jarvis-look--trying' : ''}`}>
      <div className="jarvis-proposal-head">
        <span className="jarvis-proposal-badge"><Palette {...TAB_ICON} /> {PALETTE_BADGE[card.action]}</span>
        <strong>{card.title}</strong>
      </div>
      <div className="jarvis-look__strip" role="img" aria-label={COLOR_NAMES.map(([key, name]) => `${name} ${palette.colors[key]}`).join(', ')}>
        {COLOR_NAMES.map(([key, name]) => {
          const gradient = isGradientSlot(key) ? gradients?.[key] : undefined;
          return <span key={key} style={{ background: gradient ? gradientCss(gradient) : palette.colors[key] }} title={name} />;
        })}
      </div>
      <p className="jarvis-look__facts">
        {palette.mode === 'dark' ? 'Tmavý režim' : 'Světlý režim'}
        {fonts.length > 0 && ` · písmo ${fonts.join(' a ')}`}
      </p>
      {card.changes && (
        <dl className="jarvis-proposal-changes">
          {card.changes.map((change) => (
            <div key={change.label} className="jarvis-proposal-change">
              <dt>{change.label}</dt>
              <dd>
                <span className="jarvis-proposal-from">{change.fromSwatch && <Dot paint={change.fromSwatch} />}{change.fromText}</span>
                <span className="jarvis-proposal-arrow" aria-label="změněno na">→</span>
                <span className="jarvis-proposal-to">{change.toSwatch && <Dot paint={change.toSwatch} />}{change.toText}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {card.warnings?.map((warning) => <div key={warning} className="jarvis-look__warning">{warning}</div>)}
      {card.note && <p className="jarvis-proposal-reason">{card.note}</p>}
      <div className="jarvis-proposal-buttons">
        <Status decision={decision} />
        {open && (
          <>
            <button type="button" className="jarvis-proposal-apply" onClick={() => onAction('save')} disabled={disabled || busy}>
              {busy ? 'Ukládám…' : card.action === 'use' ? 'Používat' : 'Uložit a používat'}
            </button>
            {trying ? (
              <button type="button" className="jarvis-proposal-reject" onClick={() => onAction('discard')} disabled={busy}>
                Zahodit
              </button>
            ) : (
              <button type="button" className="jarvis-proposal-reject jarvis-look__try" onClick={() => onAction('try')} disabled={busy}>
                <Eye {...TAB_ICON} /> Vyzkoušet
              </button>
            )}
          </>
        )}
        {decision?.status === 'saved' && (
          <button type="button" className="jarvis-calendar-undo" onClick={() => onAction('undo')} disabled={disabled || busy}>
            {busy ? 'Vracím…' : 'Vrátit zpět'}
          </button>
        )}
        {trying && !decision && <small>{disabled && !busy ? 'Uložit půjde, až Jarvis dopíše odpověď.' : 'Zatím jen na zkoušku, celou aplikaci vidíte v ní.'}</small>}
      </div>
    </div>
  );
}

// Changes to single elements: already made, with an undo.
function StyleCard({ card, decision, busy, disabled, onAction }: CardProps & { card: JarvisStyleCard }) {
  return (
    <div className={`jarvis-look${decision?.status === 'undone' ? ' jarvis-look--undone' : ''}`}>
      <div className="jarvis-proposal-head">
        <span className="jarvis-proposal-badge"><Crosshair {...TAB_ICON} /> Vzhled prvku</span>
        <strong>{card.title}</strong>
      </div>
      <ul className="jarvis-look__rows">
        {card.rows.map((row, index) => (
          <li key={`${row.label}-${index}`}>
            <span className="jarvis-look__element">
              {row.label}
              {row.where && <small>{row.where}</small>}
            </span>
            <span className="jarvis-look__changes">
              {row.changes.map((change) => (
                <span key={change.key} className="jarvis-look__change">
                  {change.swatch && <Dot paint={change.swatch} />}
                  {change.label}: {change.text}
                </span>
              ))}
              {row.removed.length > 0 && <span className="jarvis-look__change">Původní: {row.removed.join(', ')}</span>}
            </span>
          </li>
        ))}
      </ul>
      {card.reason && <p className="jarvis-proposal-reason">{card.reason}</p>}
      <div className="jarvis-proposal-buttons">
        <Status decision={decision} />
        {decision?.status !== 'undone' && (
          <button type="button" className="jarvis-calendar-undo" onClick={() => onAction('undo')} disabled={disabled || busy}>
            {busy ? 'Vracím…' : 'Vrátit zpět'}
          </button>
        )}
      </div>
    </div>
  );
}

export default function LookCard({ card, trying, ...rest }: CardProps & { card: JarvisLookCard; trying: boolean }) {
  return card.kind === 'palette' ? <PaletteCard card={card} trying={trying} {...rest} /> : <StyleCard card={card} {...rest} />;
}

// While a palette is being tried on and the chat with its card is closed, this
// bar keeps Uložit / Zahodit at hand.
export function PalettePreviewBar({ name, busy, onSave, onDiscard }: { name: string; busy: boolean; onSave: () => void; onDiscard: () => void }) {
  return (
    <div className="palette-preview-bar" role="status">
      <Palette {...TAB_ICON} />
      <span className="palette-preview-bar__text">Zkoušíte paletu <strong>{name}</strong></span>
      <button type="button" className="palette-preview-bar__save" onClick={onSave} disabled={busy}>{busy ? 'Ukládám…' : 'Uložit'}</button>
      <button type="button" className="palette-preview-bar__discard" onClick={onDiscard} disabled={busy}><Undo2 {...TAB_ICON} /> Vrátit</button>
    </div>
  );
}

/** The element the user pointed at, by the message box. */
export function PickedChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <div className="jarvis-context jarvis-context--picked" title="Jarvis ví, na který prvek jste ukázali – „tohle“ myslí jeho">
      <Crosshair {...TAB_ICON} size={13} />
      <span>{label}</span>
      <button type="button" onClick={onRemove} aria-label="Zrušit vybraný prvek" title="Zrušit vybraný prvek"><X {...TAB_ICON} size={13} /></button>
    </div>
  );
}
