import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { TAB_ICON } from '../ui/icons';
import { useTheme } from './ThemeContext';
import './ElementStylesSection.css';

// Motivy › Úpravy prvků: what the user had Jarvis change on single elements
// (a green "+ Přidat", a dark table header), with a way back for each.
export default function ElementStylesSection() {
  const { uiStyles, removeUiStyles } = useTheme();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { rules } = uiStyles;

  const remove = async (ids: string[] | 'all') => {
    setBusy(true);
    setError(null);
    try {
      await removeUiStyles(ids);
      setConfirming(false);
    } catch {
      setError('Úpravu se nepodařilo zrušit.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="palettes-elements" className="palette-section" aria-labelledby="palettes-elements-title">
      <div className="palette-section__header element-styles__header">
        <div>
          <h3 id="palettes-elements-title" className="palette-manager__section-title">
            Úpravy prvků
            <span className="palette-section__count">{rules.length}</span>
          </h3>
          <p>
            Vlastní vzhled jednotlivých tlačítek, textů a dalších prvků; vidíte ho jen vy a platí i po změně palety.
            Nový řekněte Jarvisovi, třeba „udělej tlačítko Přidat zelené“, nebo mu prvek ukažte tlačítkem Ukázat prvek.
          </p>
        </div>
        {rules.length > 1 && (
          <div className="element-styles__all">
            {confirming ? (
              <>
                <span>Zrušit všechny úpravy?</span>
                <button type="button" className="element-styles__button element-styles__button--danger" onClick={() => void remove('all')} disabled={busy}>
                  Zrušit všechny
                </button>
                <button type="button" className="element-styles__button" onClick={() => setConfirming(false)} disabled={busy}>
                  Nechat
                </button>
              </>
            ) : (
              <button type="button" className="element-styles__button" onClick={() => setConfirming(true)}>
                Zrušit všechny
              </button>
            )}
          </div>
        )}
      </div>
      {error && <div className="palette-column__empty" role="alert">{error}</div>}
      {rules.length === 0 ? (
        <div className="palette-column__empty">Zatím žádné. Všechno má vzhled podle palety.</div>
      ) : (
        <ul className="element-styles__list">
          {[...rules].reverse().map((rule) => (
            <li key={rule.id}>
              <span className="element-styles__name">
                {rule.label}
                {rule.where && <small>{rule.where}</small>}
              </span>
              <span className="element-styles__changes">
                {rule.changes.map((change) => (
                  <span key={change.key}>
                    {change.swatch && <i style={{ background: change.swatch }} aria-hidden="true" />}
                    {change.label}: {change.text}
                  </span>
                ))}
              </span>
              <button
                type="button"
                className="element-styles__remove"
                onClick={() => void remove([rule.id])}
                disabled={busy}
                title="Zrušit úpravu"
                aria-label={`Zrušit úpravu: ${rule.label}`}
              >
                <Trash2 {...TAB_ICON} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
