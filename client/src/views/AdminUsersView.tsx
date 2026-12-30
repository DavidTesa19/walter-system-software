import { useCallback, useEffect, useMemo, useState } from 'react';
import type { UserRole } from '../auth/AuthContext';
import { useAuth } from '../auth/AuthContext';
import { apiGet, apiPatch, apiPost } from '../utils/api';
import ActivityIndicator from '../activity/ActivityIndicator';
import { useActivity } from '../activity/ActivityContext';
import { ADMIN_USERS_RECORD_SCOPE } from '../activity/activityKeys';
import './AdminUsersView.css';

type AccessScope = 'all' | 'standard' | 'projects' | 'growth';

interface ManagedUser {
  id: number;
  username: string;
  role: UserRole;
  accessScope: AccessScope;
  notificationEmail?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

interface CreateUserFormState {
  username: string;
  password: string;
  role: UserRole;
  accessScope: AccessScope;
  notificationEmail: string;
}

const ROLE_OPTIONS: Array<{ value: UserRole; label: string; description: string }> = [
  { value: 'admin', label: 'Admin', description: 'Plný přístup včetně správy uživatelů' },
  { value: 'manager', label: 'Manager', description: 'Vše kromě analytiky, budoucích funkcí a správy uživatelů' },
  { value: 'salesman', label: 'Salesman', description: 'Zakázky, subjekty, teamchat a motivy' },
  { value: 'viewer', label: 'Viewer', description: 'Pouze pro čtení, stejný přístup jako Salesman' },
];

// The sections' names as the menu shows them (standard = Veřejné, projects =
// Neveřejné); "Standard" and "Projekty" were their names before the rename.
const ACCESS_SCOPE_OPTIONS: Array<{ value: AccessScope; label: string; description: string }> = [
  { value: 'all', label: 'Všechny sekce', description: 'Veřejné, Neveřejné i Growth Club' },
  { value: 'standard', label: 'Veřejné', description: 'Jen zakázky a subjekty sekce Veřejné' },
  { value: 'projects', label: 'Neveřejné', description: 'Jen zakázky a subjekty sekce Neveřejné' },
  { value: 'growth', label: 'Growth Club', description: 'Jen zakázky a subjekty sekce Growth Club' },
];

const formatDateTime = (value?: string | null): string => {
  if (!value) {
    return 'Neznámé';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Neznámé';
  }

  return new Intl.DateTimeFormat('cs-CZ', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
};

const INITIAL_CREATE_FORM: CreateUserFormState = {
  username: '',
  password: '',
  role: 'viewer',
  accessScope: 'all',
  notificationEmail: '',
};

const normalizeNotificationEmailInput = (value: string | null | undefined): string => value?.trim() ?? '';

export default function AdminUsersView() {
  const { user } = useAuth();
  const { getItemActivity, markItemSeen } = useActivity();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [draftRoles, setDraftRoles] = useState<Record<number, UserRole>>({});
  const [draftScopes, setDraftScopes] = useState<Record<number, AccessScope>>({});
  const [draftNotificationEmails, setDraftNotificationEmails] = useState<Record<number, string>>({});
  const [passwordDrafts, setPasswordDrafts] = useState<Record<number, string>>({});
  const [createForm, setCreateForm] = useState<CreateUserFormState>(INITIAL_CREATE_FORM);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [savingById, setSavingById] = useState<Record<number, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadUsers = useCallback(async (refresh = false) => {
    if (refresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }

    setError(null);

    try {
      const data = await apiGet<ManagedUser[]>('/users');
      const rows = Array.isArray(data) ? data : [];
      setUsers(rows);
      setDraftRoles(
        rows.reduce<Record<number, UserRole>>((accumulator, row) => {
          accumulator[row.id] = row.role;
          return accumulator;
        }, {})
      );
      setDraftScopes(
        rows.reduce<Record<number, AccessScope>>((accumulator, row) => {
          accumulator[row.id] = row.accessScope;
          return accumulator;
        }, {})
      );
      setDraftNotificationEmails(
        rows.reduce<Record<number, string>>((accumulator, row) => {
          accumulator[row.id] = normalizeNotificationEmailInput(row.notificationEmail);
          return accumulator;
        }, {})
      );
      setPasswordDrafts(
        rows.reduce<Record<number, string>>((accumulator, row) => {
          accumulator[row.id] = '';
          return accumulator;
        }, {})
      );
    } catch (loadError) {
      console.error('Failed to load users:', loadError);
      setError(loadError instanceof Error ? loadError.message : 'Nepodařilo se načíst uživatele.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const counts = useMemo(() => {
    return users.reduce(
      (accumulator, currentUser) => {
        accumulator.total += 1;
        accumulator[currentUser.accessScope] += 1;
        return accumulator;
      },
      { total: 0, all: 0, standard: 0, projects: 0, growth: 0 }
    );
  }, [users]);

  const handleScopeChange = (userId: number, nextScope: AccessScope) => {
    setDraftScopes((current) => ({
      ...current,
      [userId]: nextScope,
    }));
    setSuccessMessage(null);
  };

  const handleRoleChange = (userId: number, nextRole: UserRole) => {
    setDraftRoles((current) => ({
      ...current,
      [userId]: nextRole,
    }));
    setSuccessMessage(null);
  };

  const handlePasswordDraftChange = (userId: number, nextPassword: string) => {
    setPasswordDrafts((current) => ({
      ...current,
      [userId]: nextPassword,
    }));
    setSuccessMessage(null);
  };

  const handleNotificationEmailChange = (userId: number, nextEmail: string) => {
    setDraftNotificationEmails((current) => ({
      ...current,
      [userId]: nextEmail,
    }));
    setSuccessMessage(null);
  };

  const handleCreateFormChange = <K extends keyof CreateUserFormState>(field: K, value: CreateUserFormState[K]) => {
    setCreateForm((current) => ({
      ...current,
      [field]: value,
    }));
    setSuccessMessage(null);
  };

  const handleSave = async (managedUser: ManagedUser) => {
    const nextRole = draftRoles[managedUser.id] ?? managedUser.role;
    const nextScope = draftScopes[managedUser.id] ?? managedUser.accessScope;
    const nextNotificationEmail = normalizeNotificationEmailInput(draftNotificationEmails[managedUser.id]);
    const currentNotificationEmail = normalizeNotificationEmailInput(managedUser.notificationEmail);
    if (
      nextRole === managedUser.role
      && nextScope === managedUser.accessScope
      && nextNotificationEmail === currentNotificationEmail
    ) {
      return;
    }

    setSavingById((current) => ({ ...current, [managedUser.id]: true }));
    setError(null);
    setSuccessMessage(null);

    try {
      const payload: Record<string, unknown> = {};
      if (nextRole !== managedUser.role) payload.role = nextRole;
      if (nextScope !== managedUser.accessScope) payload.accessScope = nextScope;
      if (nextNotificationEmail !== currentNotificationEmail) payload.notificationEmail = nextNotificationEmail;

      const updatedUser = await apiPatch<ManagedUser>(`/users/${managedUser.id}`, payload);
      setUsers((current) => current.map((entry) => (entry.id === managedUser.id ? updatedUser : entry)));
      setDraftRoles((current) => ({
        ...current,
        [managedUser.id]: updatedUser.role,
      }));
      setDraftScopes((current) => ({
        ...current,
        [managedUser.id]: updatedUser.accessScope,
      }));
      setDraftNotificationEmails((current) => ({
        ...current,
        [managedUser.id]: normalizeNotificationEmailInput(updatedUser.notificationEmail),
      }));
      markItemSeen(ADMIN_USERS_RECORD_SCOPE, updatedUser.id, updatedUser.updatedAt ?? updatedUser.createdAt ?? null);
      setSuccessMessage(`Uživatel ${managedUser.username} byl upraven.`);
    } catch (saveError) {
      console.error('Failed to update user settings:', saveError);
      setError(saveError instanceof Error ? saveError.message : 'Nepodařilo se uložit změny.');
    } finally {
      setSavingById((current) => ({ ...current, [managedUser.id]: false }));
    }
  };

  const handleCreateUser = async () => {
    const username = createForm.username.trim();
    const password = createForm.password.trim();

    if (!username || !password) {
      setError('U nového uživatele vyplňte uživatelské jméno i heslo.');
      return;
    }

    setIsCreating(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const createdUser = await apiPost<ManagedUser>('/users', {
        username,
        password,
        role: createForm.role,
        accessScope: createForm.accessScope,
        notificationEmail: normalizeNotificationEmailInput(createForm.notificationEmail),
      });

      setUsers((current) => [createdUser, ...current]);
      setDraftRoles((current) => ({ ...current, [createdUser.id]: createdUser.role }));
      setDraftScopes((current) => ({ ...current, [createdUser.id]: createdUser.accessScope }));
      setDraftNotificationEmails((current) => ({
        ...current,
        [createdUser.id]: normalizeNotificationEmailInput(createdUser.notificationEmail),
      }));
      setPasswordDrafts((current) => ({ ...current, [createdUser.id]: '' }));
      setCreateForm(INITIAL_CREATE_FORM);
      markItemSeen(ADMIN_USERS_RECORD_SCOPE, createdUser.id, createdUser.updatedAt ?? createdUser.createdAt ?? null);
      setSuccessMessage(`Uživatel ${createdUser.username} byl vytvořen.`);
    } catch (createError) {
      console.error('Failed to create user:', createError);
      setError(createError instanceof Error ? createError.message : 'Nepodařilo se vytvořit uživatele.');
    } finally {
      setIsCreating(false);
    }
  };

  const handleResetPassword = async (managedUser: ManagedUser) => {
    const nextPassword = (passwordDrafts[managedUser.id] ?? '').trim();
    if (!nextPassword) {
      setError(`Zadejte nové heslo pro uživatele ${managedUser.username}.`);
      return;
    }

    setSavingById((current) => ({ ...current, [managedUser.id]: true }));
    setError(null);
    setSuccessMessage(null);

    try {
      const updatedUser = await apiPatch<ManagedUser>(`/users/${managedUser.id}`, { password: nextPassword });
      setUsers((current) => current.map((entry) => (entry.id === managedUser.id ? updatedUser : entry)));
      setPasswordDrafts((current) => ({
        ...current,
        [managedUser.id]: '',
      }));
      markItemSeen(ADMIN_USERS_RECORD_SCOPE, updatedUser.id, updatedUser.updatedAt ?? updatedUser.createdAt ?? null);
      setSuccessMessage(`Heslo uživatele ${managedUser.username} bylo změněno.`);
    } catch (saveError) {
      console.error('Failed to reset password:', saveError);
      setError(saveError instanceof Error ? saveError.message : 'Nepodařilo se změnit heslo.');
    } finally {
      setSavingById((current) => ({ ...current, [managedUser.id]: false }));
    }
  };

  if (user?.role !== 'admin') {
    return (
      <div className="admin-users-view">
        <div className="admin-users-card admin-users-card--narrow">
          <h1>Správa uživatelů</h1>
          <p>Tato sekce je dostupná pouze administrátorům.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="admin-users-view">
      <div className="admin-users-header">
        <div>
          <span className="admin-users-eyebrow">Správa</span>
          <h1>Správa uživatelů</h1>
          <p>Nastavte roli uživatele a určete, jestli vidí Veřejné, Neveřejné, Growth Club, nebo vše.</p>
        </div>
        <button
          type="button"
          className="admin-users-refresh"
          onClick={() => loadUsers(true)}
          disabled={isRefreshing}
        >
          {isRefreshing ? 'Obnovuji…' : 'Obnovit'}
        </button>
      </div>

      <div className="admin-users-metrics">
        <div className="admin-users-metric">
          <span className="admin-users-metric-value">{counts.total}</span>
          <span className="admin-users-metric-label">Uživatelů celkem</span>
        </div>
        <div className="admin-users-metric">
          <span className="admin-users-metric-value">{counts.all}</span>
          <span className="admin-users-metric-label">Všechny sekce</span>
        </div>
        <div className="admin-users-metric">
          <span className="admin-users-metric-value">{counts.standard}</span>
          <span className="admin-users-metric-label">Jen Veřejné</span>
        </div>
        <div className="admin-users-metric">
          <span className="admin-users-metric-value">{counts.projects}</span>
          <span className="admin-users-metric-label">Jen Neveřejné</span>
        </div>
        <div className="admin-users-metric">
          <span className="admin-users-metric-value">{counts.growth}</span>
          <span className="admin-users-metric-label">Jen Growth Club</span>
        </div>
      </div>

      {error && <div className="admin-users-feedback admin-users-feedback--error">{error}</div>}
      {successMessage && <div className="admin-users-feedback admin-users-feedback--success">{successMessage}</div>}

      <div className="admin-users-card">
        <div className="admin-users-create-header">
          <div>
            <h2>Nový uživatel</h2>
            <p>Vytvořte účet a rovnou nastavte jeho roli i přístup do systému.</p>
          </div>
        </div>
        <div className="admin-users-create-grid">
          <label className="admin-users-scope-field">
            <span>Uživatelské jméno</span>
            <input
              type="text"
              value={createForm.username}
              onChange={(event) => handleCreateFormChange('username', event.target.value)}
              placeholder="napr. novak"
              autoComplete="username"
            />
          </label>
          <label className="admin-users-scope-field">
            <span>Počáteční heslo</span>
            <input
              type="password"
              value={createForm.password}
              onChange={(event) => handleCreateFormChange('password', event.target.value)}
              placeholder="Zadejte heslo"
              autoComplete="new-password"
            />
          </label>
          <label className="admin-users-scope-field">
            <span>Role</span>
            <select
              value={createForm.role}
              onChange={(event) => handleCreateFormChange('role', event.target.value as UserRole)}
            >
              {ROLE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-users-scope-field">
            <span>Přístup</span>
            <select
              value={createForm.accessScope}
              onChange={(event) => handleCreateFormChange('accessScope', event.target.value as AccessScope)}
            >
              {ACCESS_SCOPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-users-scope-field">
            <span>Notifikační e-mail</span>
            <input
              type="email"
              value={createForm.notificationEmail}
              onChange={(event) => handleCreateFormChange('notificationEmail', event.target.value)}
              placeholder="napr. upozorneni@firma.cz"
              autoComplete="email"
            />
          </label>
        </div>
        <div className="admin-users-create-actions">
          <span className="admin-users-inline-note">
            Uživatel se vytvoří okamžitě a heslo bude uloženo jako nové přihlašovací heslo.
          </span>
          <button
            type="button"
            className="admin-users-save"
            onClick={handleCreateUser}
            disabled={isCreating}
          >
            {isCreating ? 'Vytvářím…' : 'Vytvořit uživatele'}
          </button>
        </div>
      </div>

      <div className="admin-users-card">
        <div className="admin-users-list-header">
          <div>
            <h2>Existující uživatelé</h2>
            <p>Upravujte role, přístup a přihlašovací hesla na jednom místě.</p>
          </div>
          <div className="admin-users-list-count">{users.length}</div>
        </div>
        {isLoading ? (
          <div className="admin-users-state">Načítání uživatelů…</div>
        ) : users.length === 0 ? (
          <div className="admin-users-state">Žádní uživatelé nebyli nalezeni.</div>
        ) : (
          <div className="admin-users-table-wrap">
            <table className="admin-users-table">
              <thead>
                <tr>
                  <th>Uživatel</th>
                  <th>Role</th>
                  <th>Přístup</th>
                  <th>Notifikační e-mail</th>
                  <th>Akce</th>
                </tr>
              </thead>
              <tbody>
                {users.map((managedUser) => {
                  const draftRole = draftRoles[managedUser.id] ?? managedUser.role;
                  const draftScope = draftScopes[managedUser.id] ?? managedUser.accessScope;
                  const draftNotificationEmail = draftNotificationEmails[managedUser.id] ?? normalizeNotificationEmailInput(managedUser.notificationEmail);
                  const passwordDraft = passwordDrafts[managedUser.id] ?? '';
                  const isDirty = draftRole !== managedUser.role
                    || draftScope !== managedUser.accessScope
                    || normalizeNotificationEmailInput(draftNotificationEmail) !== normalizeNotificationEmailInput(managedUser.notificationEmail);
                  const isSaving = savingById[managedUser.id] === true;
                  const isCurrentUser = managedUser.id === user.id;
                  const isAdminUser = managedUser.role === 'admin';
                  const activityState = getItemActivity(
                    ADMIN_USERS_RECORD_SCOPE,
                    managedUser.id,
                    managedUser.updatedAt ?? null,
                    managedUser.createdAt ?? null,
                  );

                  return (
                    <tr
                      key={managedUser.id}
                      onClick={() => markItemSeen(ADMIN_USERS_RECORD_SCOPE, managedUser.id, managedUser.updatedAt ?? managedUser.createdAt ?? null)}
                    >
                      <td className="admin-users-cell--identity">
                        <div className="admin-users-identity">
                          <ActivityIndicator
                            state={activityState}
                            title={activityState === 'new' ? 'Nový uživatel' : activityState === 'updated' ? 'Nedávno upravený uživatel' : undefined}
                          />
                          <strong>{managedUser.username}</strong>
                          {isCurrentUser && <span className="admin-users-self-badge">Vy</span>}
                        </div>
                        {/* Under the name: two columns of their own made the
                            table wider than a laptop screen. */}
                        {(managedUser.createdAt || managedUser.updatedAt) && (
                          <div className="admin-users-dates">
                            {managedUser.createdAt && <span>Vytvořen {formatDateTime(managedUser.createdAt)}</span>}
                            {managedUser.updatedAt && <span>Upraven {formatDateTime(managedUser.updatedAt)}</span>}
                          </div>
                        )}
                      </td>
                      <td className="admin-users-cell--role" data-label="Role">
                        <label className="admin-users-scope-field">
                          <select
                            value={draftRole}
                            onChange={(event) => handleRoleChange(managedUser.id, event.target.value as UserRole)}
                            disabled={isSaving || isCurrentUser || isAdminUser}
                          >
                            {ROLE_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <span>{ROLE_OPTIONS.find((option) => option.value === draftRole)?.description}</span>
                        </label>
                      </td>
                      <td className="admin-users-cell--scope" data-label="Přístup">
                        <label className="admin-users-scope-field">
                          <select
                            value={draftScope}
                            onChange={(event) => handleScopeChange(managedUser.id, event.target.value as AccessScope)}
                            disabled={isSaving || isCurrentUser || isAdminUser}
                          >
                            {ACCESS_SCOPE_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <span>{ACCESS_SCOPE_OPTIONS.find((option) => option.value === draftScope)?.description}</span>
                        </label>
                      </td>
                      <td className="admin-users-cell--email" data-label="Notifikační e-mail">
                        <label className="admin-users-scope-field">
                          <input
                            type="email"
                            value={draftNotificationEmail}
                            onChange={(event) => handleNotificationEmailChange(managedUser.id, event.target.value)}
                            placeholder="bez notifikací"
                            autoComplete="email"
                            disabled={isSaving}
                          />
                          <span>Vyplněná adresa dostane e-mail po novém veřejném odeslání formuláře.</span>
                        </label>
                      </td>
                      <td className="admin-users-cell--actions">
                        <div className="admin-users-actions-cell">
                          <button
                            type="button"
                            className="admin-users-save"
                            onClick={() => handleSave(managedUser)}
                            disabled={!isDirty || isSaving}
                          >
                            {isSaving ? 'Ukládám…' : 'Uložit'}
                          </button>
                          <label className="admin-users-password-field">
                            <span>Nové heslo</span>
                            <input
                              type="password"
                              value={passwordDraft}
                              onChange={(event) => handlePasswordDraftChange(managedUser.id, event.target.value)}
                              placeholder="Změna hesla"
                              autoComplete="new-password"
                              disabled={isSaving}
                            />
                          </label>
                          <button
                            type="button"
                            className="admin-users-save admin-users-save--secondary"
                            onClick={() => handleResetPassword(managedUser)}
                            disabled={!passwordDraft.trim() || isSaving}
                          >
                            {isSaving ? 'Ukládám…' : 'Nastavit heslo'}
                          </button>
                          {isCurrentUser && <div className="admin-users-inline-note">Vlastní roli ani přístup zde nelze měnit, ale notifikační e-mail ano.</div>}
                          {!isCurrentUser && isAdminUser && <div className="admin-users-inline-note">Role a přístup Admina nelze měnit, ale notifikační e-mail ano.</div>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}