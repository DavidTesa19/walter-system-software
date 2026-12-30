import { Fragment, useState, useEffect, useCallback } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { API_BASE } from '../usersGrid/constants';
import { SECTION_LABELS } from '../utils/analytics';
import { TAB_ICON } from '../ui/icons';
import './AnalyticsView.css';

interface AnalyticsSummary {
  loginPageViews: number;
  successfulLogins: number;
  failedLogins: number;
  totalLoginAttempts: number;
  userSignIns: Record<string, number>;
  totalActiveSeconds: number;
  userActiveTime: Record<string, number>;
  sectionVisits: Record<string, number>;
  userSectionVisits: Record<string, Record<string, number>>;
  sectionActiveTime: Record<string, number>;
  userSectionActiveTime: Record<string, Record<string, number>>;
  /** Each person's sign-ins (the server sends only those). */
  userActivityLogs?: Record<string, { event_type: string; section?: string; created_at: string }[]>;
  formClicks: {
    fromLogin: number;
    fromApp: number;
    total: number;
  };
}

function formatDuration(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  // Past an hour the seconds are noise, and a phone has no room for them.
  if (hours > 0) return `${hours} h ${minutes} min`;
  const seconds = totalSeconds % 60;
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

const formatLogin = (value: string | null | undefined): string => {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return 'Neznámý čas';
  return date.toLocaleString('cs-CZ', { dateStyle: 'short', timeStyle: 'short' });
};

const loginTime = (value: string | null | undefined): number => {
  const time = value ? new Date(value).getTime() : 0;
  return Number.isNaN(time) ? 0 : time;
};

const sectionLabel = (key: string): string => SECTION_LABELS[key] || key;

const AnalyticsView = () => {
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedUser, setExpandedUser] = useState<string | null>(null);

  const getToken = (): string | null => {
    try {
      const stored = localStorage.getItem('walterUser');
      if (stored) return JSON.parse(stored).token || null;
    } catch { /* ignore */ }
    return null;
  };

  const fetchSummary = useCallback(async () => {
    const token = getToken();
    if (!token) return;

    try {
      setLoading(true);
      const response = await fetch(`${API_BASE}/api/analytics/summary`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      if (!response.ok) throw new Error('Failed to fetch analytics');
      const data = await response.json();
      setSummary(data);
      setError(null);
    } catch (err) {
      setError('Nepodařilo se načíst analytická data');
      console.error('Analytics fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSummary();
    // Auto-refresh every 60 seconds
    const interval = setInterval(fetchSummary, 60_000);
    return () => clearInterval(interval);
  }, [fetchSummary]);

  const sectionKeys = summary
    ? Object.keys(summary.sectionVisits).sort((a, b) => summary.sectionVisits[b] - summary.sectionVisits[a])
    : [];

  const allUsersWithActivity = summary
    ? Array.from(
        new Set([
          ...Object.keys(summary.userSignIns),
          ...Object.keys(summary.userActiveTime),
          ...Object.keys(summary.userSectionVisits),
        ])
      ).sort()
    : [];

  return (
    <div className="an-view">
      <header className="an-header">
        <div>
          <span className="an-eyebrow">Analýza</span>
          <h1>Ostatní</h1>
          <p className="an-muted">Jak se aplikace používá: přihlášení, čas a navštívené obrazovky.</p>
        </div>
        <button type="button" className="an-button" onClick={() => void fetchSummary()} disabled={loading}>
          <RefreshCw {...TAB_ICON} /> Obnovit
        </button>
      </header>

      {error && <div className="an-warning" role="alert">{error}. Zkuste to znovu tlačítkem Obnovit.</div>}
      {!summary && loading && <p className="an-muted">Načítám…</p>}

      {summary && (
        <>
          <section className="an-tiles" aria-label="Souhrn">
            <div className="an-tile">
              <span className="an-tile-label">Zobrazení přihlášení</span>
              <strong className="an-tile-value">{summary.loginPageViews}</strong>
            </div>
            <div className="an-tile">
              <span className="an-tile-label">Pokusy o přihlášení</span>
              <strong className="an-tile-value">{summary.totalLoginAttempts}</strong>
            </div>
            <div className="an-tile">
              <span className="an-tile-label">Úspěšná přihlášení</span>
              <strong className="an-tile-value">{summary.successfulLogins}</strong>
            </div>
            <div className="an-tile">
              <span className="an-tile-label">Neúspěšné pokusy</span>
              <strong className="an-tile-value">{summary.failedLogins}</strong>
            </div>
            <div className="an-tile">
              <span className="an-tile-label">Celkový aktivní čas</span>
              <strong className="an-tile-value">{formatDuration(summary.totalActiveSeconds)}</strong>
            </div>
            <div className="an-tile">
              <span className="an-tile-label">Kliknutí na formulář</span>
              <strong className="an-tile-value">{summary.formClicks.total}</strong>
            </div>
          </section>

          <div className="an-grid">
            <section className="an-card">
              <h2>Navštívené obrazovky</h2>
              {sectionKeys.length === 0 ? (
                <p className="an-muted">Zatím žádná data</p>
              ) : (
                <table className="an-table">
                  <thead>
                    <tr>
                      <th>Obrazovka</th>
                      <th className="an-num">Návštěvy</th>
                      <th className="an-num">Čas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sectionKeys.map((key) => (
                      <tr key={key}>
                        <td>{sectionLabel(key)}</td>
                        <td className="an-num">{summary.sectionVisits[key]}</td>
                        <td className="an-num">{summary.sectionActiveTime[key] ? formatDuration(summary.sectionActiveTime[key]) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <div className="an-stack">
              <section className="an-card">
                <h2>Poměr přihlášení</h2>
                <div className="an-ratio" aria-hidden="true">
                  {summary.successfulLogins > 0 && (
                    <span
                      className="an-ratio-ok"
                      style={{ width: `${(summary.successfulLogins / summary.totalLoginAttempts) * 100}%` }}
                    />
                  )}
                  {summary.failedLogins > 0 && (
                    <span
                      className="an-ratio-failed"
                      style={{ width: `${(summary.failedLogins / summary.totalLoginAttempts) * 100}%` }}
                    />
                  )}
                </div>
                <div className="an-legend">
                  <span><i className="an-ratio-ok" /> Úspěšné: {summary.successfulLogins}</span>
                  <span><i className="an-ratio-failed" /> Neúspěšné: {summary.failedLogins}</span>
                </div>
              </section>

              <section className="an-card">
                <h2>Kliknutí na formulář</h2>
                <table className="an-table">
                  <thead>
                    <tr>
                      <th>Odkud</th>
                      <th className="an-num">Kliknutí</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Z přihlašovací stránky</td>
                      <td className="an-num">{summary.formClicks.fromLogin}</td>
                    </tr>
                    <tr>
                      <td>Z menu aplikace</td>
                      <td className="an-num">{summary.formClicks.fromApp}</td>
                    </tr>
                    <tr className="an-total">
                      <td>Celkem</td>
                      <td className="an-num">{summary.formClicks.total}</td>
                    </tr>
                  </tbody>
                </table>
              </section>
            </div>
          </div>

          <section className="an-card">
            <h2>Aktivita uživatelů</h2>
            {allUsersWithActivity.length === 0 ? (
              <p className="an-muted">Zatím žádná data</p>
            ) : (
              <table className="an-table">
                <thead>
                  <tr>
                    <th>Uživatel</th>
                    <th className="an-num an-wide">Přihlášení</th>
                    <th className="an-num">Aktivní čas</th>
                    <th className="an-num">Návštěvy</th>
                  </tr>
                </thead>
                <tbody>
                  {allUsersWithActivity.map((username) => {
                    const sectionEntries = Object.entries(summary.userSectionVisits[username] || {}).sort((a, b) => b[1] - a[1]);
                    const logins = [...(summary.userActivityLogs?.[username] ?? [])].sort(
                      (a, b) => loginTime(b.created_at) - loginTime(a.created_at)
                    );
                    const isExpanded = expandedUser === username;

                    return (
                      <Fragment key={username}>
                        {/* The row takes a click anywhere; the name is a real
                            button, so the keyboard reaches it too (its click
                            bubbles up to the row). */}
                        <tr className="an-user" onClick={() => setExpandedUser(isExpanded ? null : username)}>
                          <td>
                            <button type="button" className="an-user-toggle" aria-expanded={isExpanded}>
                              <ChevronRight {...TAB_ICON} /> {username}
                            </button>
                          </td>
                          <td className="an-num an-wide">{summary.userSignIns[username] || 0}</td>
                          <td className="an-num">{formatDuration(summary.userActiveTime[username] || 0)}</td>
                          <td className="an-num">{sectionEntries.reduce((sum, [, visits]) => sum + visits, 0)}</td>
                        </tr>
                        {isExpanded && sectionEntries.map(([section, count]) => (
                          <tr key={`${username}-${section}`} className="an-user-section">
                            <td>{sectionLabel(section)}</td>
                            <td className="an-wide" />
                            <td className="an-num">
                              {summary.userSectionActiveTime[username]?.[section]
                                ? formatDuration(summary.userSectionActiveTime[username][section])
                                : '—'}
                            </td>
                            <td className="an-num">{count}</td>
                          </tr>
                        ))}
                        {isExpanded && logins.length > 0 && (
                          <tr>
                            <td colSpan={4}>
                              <div className="an-logins">
                                <h3>Přihlášení do aplikace ({logins.length})</h3>
                                <ul>
                                  {logins.map((login, index) => <li key={index}>{formatLogin(login.created_at)}</li>)}
                                </ul>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
};

export default AnalyticsView;
