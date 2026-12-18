'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  ClipboardCheck,
  FileClock,
  Lock,
  Pencil,
  Plug,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { RoleBadge, formatDateTime } from '@/components/ClinicalBadges';
import { SortableHeader } from '@/components/SortableHeader';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import {
  compareSortValues,
  toTimestamp,
  useTableSort,
  type SortValue,
} from '@/lib/table-sort';
import type {
  AppSettings,
  AuditLog,
  Encounter,
  PublicUser,
  SessionUser,
  UserRole,
} from '@/lib/types';

interface EncounterWithPatient extends Encounter {
  patient_name: string;
}

type AdminUserSortKey =
  | 'username'
  | 'full_name'
  | 'role'
  | 'staff_id'
  | 'department'
  | 'actions';

const ADMIN_USER_ACCESSORS: Record<
  AdminUserSortKey,
  (u: PublicUser) => SortValue
> = {
  username: (u) => u.username,
  full_name: (u) => u.full_name,
  role: (u) => u.role,
  staff_id: (u) => u.provider_or_tech_id,
  department: (u) => u.department,
  actions: (u) => toTimestamp(u.created_at) ?? u.id,
};

const ADMIN_USER_DESC_FIRST_KEYS: readonly AdminUserSortKey[] = ['actions'];

function defaultAdminUserComparator(a: PublicUser, b: PublicUser): number {
  return (
    compareSortValues(toTimestamp(a.created_at), toTimestamp(b.created_at), 'desc') ||
    b.id - a.id
  );
}

type AdminEncounterSortKey =
  | 'encounter'
  | 'patient'
  | 'facility'
  | 'payer'
  | 'authorization'
  | 'edit';

const ADMIN_ENCOUNTER_ACCESSORS: Record<
  AdminEncounterSortKey,
  (enc: EncounterWithPatient) => SortValue
> = {
  encounter: (enc) => enc.encounter_id,
  patient: (enc) => enc.patient_name,
  facility: (enc) =>
    `${enc.facility_name || ''} ${enc.patient_class || ''}`.trim(),
  payer: (enc) => `${enc.payer_name || ''} ${enc.plan_name || ''}`.trim(),
  authorization: (enc) =>
    `${enc.authorization_status || 'Pending'} ${enc.authorization_number || ''}`.trim(),
  edit: (enc) => toTimestamp(enc.encounter_start),
};

const ADMIN_ENCOUNTER_DESC_FIRST_KEYS: readonly AdminEncounterSortKey[] = [
  'edit',
];

function defaultAdminEncounterComparator(
  a: EncounterWithPatient,
  b: EncounterWithPatient
): number {
  return (
    compareSortValues(
      toTimestamp(a.encounter_start),
      toTimestamp(b.encounter_start),
      'desc'
    ) || compareSortValues(a.encounter_id, b.encounter_id, 'desc')
  );
}

type AdminAuditSortKey =
  | 'id'
  | 'event_type'
  | 'actor'
  | 'accession'
  | 'tier'
  | 'details'
  | 'time';

const ADMIN_AUDIT_ACCESSORS: Record<
  AdminAuditSortKey,
  (l: AuditLog) => SortValue
> = {
  id: (l) => l.id,
  event_type: (l) => l.event_type,
  actor: (l) => l.actor_username || 'system',
  accession: (l) => l.accession_number || l.record_id,
  tier: (l) =>
    l.source_tier || l.target_tier
      ? `${l.source_tier || ''} -> ${l.target_tier || ''}`
      : null,
  details: (l) => l.details,
  time: (l) => toTimestamp(l.created_at) ?? l.id,
};

const ADMIN_AUDIT_DESC_FIRST_KEYS: readonly AdminAuditSortKey[] = [
  'id',
  'time',
];

function defaultAdminAuditComparator(a: AuditLog, b: AuditLog): number {
  return b.id - a.id;
}

export default function AdminPage() {
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [tab, setTab] = useState<'users' | 'encounters' | 'audit'>('users');
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [encounters, setEncounters] = useState<EncounterWithPatient[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);

  const {
    sortedRows: sortedUsers,
    sortKey: userSortKey,
    sortDirection: userSortDir,
    onSort: onSortUsers,
  } = useTableSort(users, {
    accessors: ADMIN_USER_ACCESSORS,
    initialKey: null,
    defaultComparator: defaultAdminUserComparator,
    descFirstKeys: ADMIN_USER_DESC_FIRST_KEYS,
  });

  const {
    sortedRows: sortedEncounters,
    sortKey: encSortKey,
    sortDirection: encSortDir,
    onSort: onSortEncounters,
  } = useTableSort(encounters, {
    accessors: ADMIN_ENCOUNTER_ACCESSORS,
    initialKey: null,
    defaultComparator: defaultAdminEncounterComparator,
    descFirstKeys: ADMIN_ENCOUNTER_DESC_FIRST_KEYS,
  });

  const {
    sortedRows: sortedLogs,
    sortKey: logSortKey,
    sortDirection: logSortDir,
    onSort: onSortLogs,
  } = useTableSort(logs, {
    accessors: ADMIN_AUDIT_ACCESSORS,
    initialKey: 'time',
    initialDirection: 'desc',
    defaultComparator: defaultAdminAuditComparator,
    descFirstKeys: ADMIN_AUDIT_DESC_FIRST_KEYS,
  });

  const [encSearch, setEncSearch] = useState('');
  const [editingEnc, setEditingEnc] = useState<EncounterWithPatient | null>(
    null
  );
  const [authStatusInput, setAuthStatusInput] = useState('');
  const [authNumInput, setAuthNumInput] = useState('');
  const [encStatusInput, setEncStatusInput] = useState('');
  const [savingEnc, setSavingEnc] = useState(false);

  const [logSearch, setLogSearch] = useState('');
  const [logTier, setLogTier] = useState('ALL');

  // Create User form
  const [userForm, setUserForm] = useState({
    username: '',
    password: '',
    full_name: '',
    role: 'DOCTOR' as UserRole,
    provider_or_tech_id: '',
    department: '',
  });
  const [creatingUser, setCreatingUser] = useState(false);

  // Edit User modal state
  const [editingUser, setEditingUser] = useState<PublicUser | null>(null);
  const [editUserForm, setEditUserForm] = useState({
    username: '',
    full_name: '',
    role: 'DOCTOR' as UserRole,
    provider_or_tech_id: '',
    department: '',
    password: '',
  });
  const [savingUser, setSavingUser] = useState(false);

  // Integrations settings
  const [pacsUrlTemplate, setPacsUrlTemplate] = useState('');
  const [aiEndpointUrl, setAiEndpointUrl] = useState('');
  const [orderAccessAgentUrl, setOrderAccessAgentUrl] = useState('');
  const [acquireCheckAgentUrl, setAcquireCheckAgentUrl] = useState('');
  const [followUpCloseAgentUrl, setFollowUpCloseAgentUrl] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.user) setCurrentUser(d.user);
      })
      .finally(() => setAuthChecked(true));
  }, []);

  const loadAdminData = useCallback(async () => {
    if (currentUser?.role !== 'ADMIN') return;
    const [uRes, eRes, aRes, sRes] = await Promise.all([
      fetch('/api/users', { cache: 'no-store' }),
      fetch(`/api/encounters?search=${encodeURIComponent(encSearch)}`, {
        cache: 'no-store',
      }),
      fetch(
        `/api/audit-logs?tier=${encodeURIComponent(logTier)}&search=${encodeURIComponent(logSearch)}&limit=150`,
        { cache: 'no-store' }
      ),
      fetch('/api/settings', { cache: 'no-store' }),
    ]);

    if (uRes.ok) {
      const uj = await uRes.json();
      setUsers(uj.users || []);
    }
    if (eRes.ok) {
      const ej = await eRes.json();
      setEncounters(ej.encounters || []);
    }
    if (aRes.ok) {
      const aj = await aRes.json();
      setLogs(aj.logs || []);
    }
    if (sRes.ok) {
      const sj = (await sRes.json()) as AppSettings;
      setPacsUrlTemplate(sj.pacs_url_template ?? '');
      setAiEndpointUrl(sj.ai_endpoint_url ?? '');
      setOrderAccessAgentUrl(sj.order_access_agent_url ?? '');
      setAcquireCheckAgentUrl(sj.acquire_check_agent_url ?? '');
      setFollowUpCloseAgentUrl(sj.follow_up_close_agent_url ?? '');
    }
  }, [currentUser, encSearch, logSearch, logTier]);

  useEffect(() => {
    const t = setTimeout(loadAdminData, 150);
    return () => clearTimeout(t);
  }, [loadAdminData]);

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setCreatingUser(true);
    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(userForm),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Failed to create user',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      pushToast({
        type: 'success',
        title: `Created user ${json.user.username}`,
        description: `Role: ${json.user.role}`,
      });
      setUserForm({
        username: '',
        password: '',
        full_name: '',
        role: 'DOCTOR',
        provider_or_tech_id: '',
        department: '',
      });
      loadAdminData();
    } finally {
      setCreatingUser(false);
    }
  }

  function openEditUserModal(u: PublicUser) {
    setEditingUser(u);
    setEditUserForm({
      username: u.username,
      full_name: u.full_name,
      role: u.role,
      provider_or_tech_id: u.provider_or_tech_id || '',
      department: u.department || '',
      password: '',
    });
  }

  async function handleSaveUser(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setSavingUser(true);
    try {
      const payload: Record<string, unknown> = {
        username: editUserForm.username.trim(),
        full_name: editUserForm.full_name.trim(),
        role: editUserForm.role,
        provider_or_tech_id: editUserForm.provider_or_tech_id.trim(),
        department: editUserForm.department.trim(),
      };
      if (editUserForm.password.trim()) {
        payload.password = editUserForm.password;
      }

      const res = await fetch(`/api/users/${editingUser.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Failed to update user',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      pushToast({
        type: 'success',
        title: `Updated user ${json.user.username}`,
        description: `${json.user.full_name} · ${json.user.role}`,
      });
      setEditingUser(null);
      loadAdminData();
    } finally {
      setSavingUser(false);
    }
  }

  async function handleSaveEncounter(e: React.FormEvent) {
    e.preventDefault();
    if (!editingEnc) return;
    setSavingEnc(true);
    try {
      const res = await fetch(
        `/api/encounters/${encodeURIComponent(editingEnc.encounter_id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            authorization_status: authStatusInput,
            authorization_number: authNumInput,
            encounter_status: encStatusInput,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Encounter update failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      pushToast({
        type: 'success',
        title: `Updated ${editingEnc.encounter_id}`,
        description: `Authorization: ${authStatusInput} (${authNumInput || 'N/A'})`,
      });
      setEditingEnc(null);
      loadAdminData();
    } finally {
      setSavingEnc(false);
    }
  }

  async function handleSaveIntegrations(e: React.FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pacs_url_template: pacsUrlTemplate.trim(),
          ai_endpoint_url: aiEndpointUrl.trim(),
          order_access_agent_url: orderAccessAgentUrl.trim(),
          acquire_check_agent_url: acquireCheckAgentUrl.trim(),
          follow_up_close_agent_url: followUpCloseAgentUrl.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Failed to save integrations',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      setPacsUrlTemplate(json.pacs_url_template ?? '');
      setAiEndpointUrl(json.ai_endpoint_url ?? '');
      setOrderAccessAgentUrl(json.order_access_agent_url ?? '');
      setAcquireCheckAgentUrl(json.acquire_check_agent_url ?? '');
      setFollowUpCloseAgentUrl(json.follow_up_close_agent_url ?? '');
      pushToast({
        type: 'success',
        title: 'Integrations Configuration Saved',
        description: `PACS template: ${
          json.pacs_url_template ? 'Custom URL' : 'Built-in PersistentVision'
        } · AI agent: ${
          json.ai_endpoint_url ? 'External Endpoint' : 'Built-in PersistAI RadAssist'
        } · Order & Access Agent: ${
          json.order_access_agent_url || 'http://127.0.0.1:8090'
        } · Acquire & Check Agent: ${
          json.acquire_check_agent_url || 'http://127.0.0.1:8091'
        } · Follow-Up & Close Agent: ${
          json.follow_up_close_agent_url || 'http://127.0.0.1:8092'
        }`,
      });
      loadAdminData();
    } finally {
      setSavingSettings(false);
    }
  }

  if (!authChecked) {
    return (
      <div className="p-8 text-sm text-slate-500">
        Verifying administrator permissions…
      </div>
    );
  }

  if (currentUser?.role !== 'ADMIN') {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-rose-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
          <Lock className="h-6 w-6" />
        </div>
        <h1 className="mt-4 text-lg font-bold text-slate-900">
          Administrator Access Required
        </h1>
        <p className="mt-1.5 text-sm text-slate-600">
          You are currently signed in as{' '}
          <strong>{currentUser?.full_name}</strong> ({currentUser?.role}). User
          directory management, payer authorization overrides, and full audit
          logs are restricted to the <strong>ADMIN</strong> role.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            <ShieldCheck className="h-6 w-6 text-sky-600" />
            RIS / PACS Administration & Audit
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Manage clinical user accounts, encounter insurance authorizations,
            and system-wide audit trails
          </p>
        </div>
        <button
          type="button"
          onClick={loadAdminData}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* Integrations Configuration Card */}
      <form
        onSubmit={handleSaveIntegrations}
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Plug className="h-4 w-4 text-sky-600" />
              Integrations Configuration
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Configure external PACS viewer deep-linking and external AI provisional reporting endpoints
            </p>
          </div>
          <button
            type="submit"
            disabled={savingSettings}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {savingSettings ? 'Saving…' : 'Save Integrations'}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 text-xs lg:grid-cols-2">
          <div>
            <label
              htmlFor="cfg-pacs-url-template"
              className="mb-1 block font-semibold text-slate-700"
            >
              PACS Viewer URL Template
            </label>
            <input
              id="cfg-pacs-url-template"
              type="text"
              value={pacsUrlTemplate}
              onChange={(e) => setPacsUrlTemplate(e.target.value)}
              placeholder="e.g. http://localhost:8042/persistent-vision/index.html?study={studyUid}"
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-slate-500">
              Placeholders:{' '}
              <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-800">
                {'{mrn}'}
              </code>
              ,{' '}
              <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-800">
                {'{acc}'}
              </code>
              ,{' '}
              <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-800">
                {'{studyUid}'}
              </code>
              . Leave blank to use the built-in Orthanc PersistentVision viewer.
            </p>
          </div>

          <div>
            <label
              htmlFor="cfg-ai-endpoint-url"
              className="mb-1 block font-semibold text-slate-700"
            >
              External AI Agent Endpoint URL
            </label>
            <input
              id="cfg-ai-endpoint-url"
              type="text"
              value={aiEndpointUrl}
              onChange={(e) => setAiEndpointUrl(e.target.value)}
              placeholder="e.g. http://localhost:8000/provisional-report"
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-slate-500">
              Optional <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-800">POST JSON</code>{' '}
              endpoint for provisional draft generation. Leave blank to use the built-in{' '}
              <span className="font-semibold text-slate-700">PersistAI RadAssist</span> engine.
            </p>
          </div>

          <div>
            <label
              htmlFor="cfg-order-access-agent-url"
              className="mb-1 block font-semibold text-slate-700"
            >
              Order &amp; Access Agent URL (Project 4 LangGraph)
            </label>
            <input
              id="cfg-order-access-agent-url"
              type="text"
              value={orderAccessAgentUrl}
              onChange={(e) => setOrderAccessAgentUrl(e.target.value)}
              placeholder="http://127.0.0.1:8090"
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-slate-500">
              Base URL for the Project 4 LangGraph 3-agent Order &amp; Access microservice
              (default <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-800">http://127.0.0.1:8090</code>).
            </p>
          </div>

          <div>
            <label
              htmlFor="cfg-acquire-check-agent-url"
              className="mb-1 block font-semibold text-slate-700"
            >
              Acquire &amp; Check Agent URL (Project 5 LangGraph)
            </label>
            <input
              id="cfg-acquire-check-agent-url"
              type="text"
              value={acquireCheckAgentUrl}
              onChange={(e) => setAcquireCheckAgentUrl(e.target.value)}
              placeholder="http://127.0.0.1:8091"
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-slate-500">
              Base URL for the Project 5 LangGraph 3-agent Acquire &amp; Check microservice
              (default <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-800">http://127.0.0.1:8091</code>).
            </p>
          </div>

          <div className="lg:col-span-2">
            <label
              htmlFor="cfg-follow-up-close-agent-url"
              className="mb-1 block font-semibold text-slate-700"
            >
              Follow-Up &amp; Close Agent URL (Project 6)
            </label>
            <input
              id="cfg-follow-up-close-agent-url"
              type="text"
              value={followUpCloseAgentUrl}
              onChange={(e) => setFollowUpCloseAgentUrl(e.target.value)}
              placeholder="http://127.0.0.1:8092"
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-slate-500">
              Base URL for the Project 6 LangGraph 3-agent Follow-Up &amp; Close (IFFA) microservice
              (default <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-800">http://127.0.0.1:8092</code>).
            </p>
          </div>
        </div>
      </form>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setTab('users')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition ${
            tab === 'users'
              ? 'bg-slate-900 text-white'
              : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
          }`}
        >
          <Users className="h-3.5 w-3.5" />
          User Directory ({users.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('encounters')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition ${
            tab === 'encounters'
              ? 'bg-slate-900 text-white'
              : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
          }`}
        >
          <Building2 className="h-3.5 w-3.5" />
          Encounters & Authorizations ({encounters.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('audit')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition ${
            tab === 'audit'
              ? 'bg-slate-900 text-white'
              : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
          }`}
        >
          <FileClock className="h-3.5 w-3.5" />
          Full Audit Log ({logs.length})
        </button>
      </div>

      {/* Tab 1: Users */}
      {tab === 'users' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-8">
            <div className="border-b border-slate-100 bg-slate-50 px-5 py-3 text-xs font-bold text-slate-700">
              Clinical Staff Directory
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
                  <tr>
                    <SortableHeader
                      label="Username"
                      columnKey="username"
                      activeKey={userSortKey}
                      direction={userSortDir}
                      onSort={onSortUsers}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Full Name"
                      columnKey="full_name"
                      activeKey={userSortKey}
                      direction={userSortDir}
                      onSort={onSortUsers}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Role"
                      columnKey="role"
                      activeKey={userSortKey}
                      direction={userSortDir}
                      onSort={onSortUsers}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Staff ID"
                      columnKey="staff_id"
                      activeKey={userSortKey}
                      direction={userSortDir}
                      onSort={onSortUsers}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Department"
                      columnKey="department"
                      activeKey={userSortKey}
                      direction={userSortDir}
                      onSort={onSortUsers}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Actions"
                      columnKey="actions"
                      activeKey={userSortKey}
                      direction={userSortDir}
                      onSort={onSortUsers}
                      align="right"
                      className="px-4 py-2.5 text-right"
                    />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-bold text-slate-900">
                        {u.username}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-800">
                        {u.full_name}
                      </td>
                      <td className="px-4 py-3">
                        <RoleBadge role={u.role} />
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600">
                        {u.provider_or_tech_id || '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {u.department || '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openEditUserModal(u)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Pencil className="h-3 w-3" />
                          Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-4">
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <UserPlus className="h-4 w-4 text-sky-600" />
              Create Clinical User
            </h2>
            <form
              onSubmit={handleCreateUser}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Username *
                </label>
                <input
                  required
                  value={userForm.username}
                  onChange={(e) =>
                    setUserForm({ ...userForm, username: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Password *
                </label>
                <input
                  required
                  type="password"
                  value={userForm.password}
                  onChange={(e) =>
                    setUserForm({ ...userForm, password: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Full Name *
                </label>
                <input
                  required
                  value={userForm.full_name}
                  onChange={(e) =>
                    setUserForm({ ...userForm, full_name: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Role *
                </label>
                <select
                  value={userForm.role}
                  onChange={(e) =>
                    setUserForm({
                      ...userForm,
                      role: e.target.value as UserRole,
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                >
                  <option value="DOCTOR">DOCTOR</option>
                  <option value="RADIOLOGIST">RADIOLOGIST</option>
                  <option value="TECHNOLOGIST">TECHNOLOGIST</option>
                  <option value="SCHEDULING_COORDINATOR">Scheduling Coordinator</option>
                  <option value="ADMIN">ADMIN</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Provider / Tech ID
                  </label>
                  <input
                    value={userForm.provider_or_tech_id}
                    onChange={(e) =>
                      setUserForm({
                        ...userForm,
                        provider_or_tech_id: e.target.value,
                      })
                    }
                    placeholder="e.g. RAD-902"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Department
                  </label>
                  <input
                    value={userForm.department}
                    onChange={(e) =>
                      setUserForm({ ...userForm, department: e.target.value })
                    }
                    placeholder="Radiology"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={creatingUser}
                className="w-full rounded-lg bg-sky-600 px-4 py-2.5 font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {creatingUser ? 'Creating…' : 'Create User Account'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Tab 2: Encounters & Authorizations */}
      {tab === 'encounters' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
            <div className="relative min-w-[240px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={encSearch}
                onChange={(e) => setEncSearch(e.target.value)}
                placeholder="Search encounter ID, MRN, patient, or auth number…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {editingEnc && (
            <form
              onSubmit={handleSaveEncounter}
              className="rounded-xl border border-sky-300 bg-sky-50/70 p-4 text-xs"
            >
              <div className="mb-3 flex items-center justify-between">
                <span className="font-bold text-sky-950">
                  Update Authorization: {editingEnc.encounter_id} (
                  {editingEnc.patient_name})
                </span>
                <button
                  type="button"
                  onClick={() => setEditingEnc(null)}
                  className="text-slate-600 underline"
                >
                  Cancel
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Authorization Status
                  </label>
                  <select
                    value={authStatusInput}
                    onChange={(e) => setAuthStatusInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    <option value="Approved">Approved</option>
                    <option value="Pending">Pending</option>
                    <option value="Denied">Denied</option>
                    <option value="Not Required">Not Required</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Authorization Number
                  </label>
                  <input
                    value={authNumInput}
                    onChange={(e) => setAuthNumInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Encounter Status
                  </label>
                  <input
                    value={encStatusInput}
                    onChange={(e) => setEncStatusInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="submit"
                    disabled={savingEnc}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 font-semibold text-white hover:bg-sky-700"
                  >
                    <ClipboardCheck className="h-3.5 w-3.5" />
                    {savingEnc ? 'Saving…' : 'Save Authorization'}
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
                  <tr>
                    <SortableHeader
                      label="Encounter"
                      columnKey="encounter"
                      activeKey={encSortKey}
                      direction={encSortDir}
                      onSort={onSortEncounters}
                      className="px-4 py-3"
                    />
                    <SortableHeader
                      label="Patient"
                      columnKey="patient"
                      activeKey={encSortKey}
                      direction={encSortDir}
                      onSort={onSortEncounters}
                      className="px-4 py-3"
                    />
                    <SortableHeader
                      label="Facility & Class"
                      columnKey="facility"
                      activeKey={encSortKey}
                      direction={encSortDir}
                      onSort={onSortEncounters}
                      className="px-4 py-3"
                    />
                    <SortableHeader
                      label="Payer & Plan"
                      columnKey="payer"
                      activeKey={encSortKey}
                      direction={encSortDir}
                      onSort={onSortEncounters}
                      className="px-4 py-3"
                    />
                    <SortableHeader
                      label="Authorization"
                      columnKey="authorization"
                      activeKey={encSortKey}
                      direction={encSortDir}
                      onSort={onSortEncounters}
                      className="px-4 py-3"
                    />
                    <SortableHeader
                      label="Edit"
                      columnKey="edit"
                      activeKey={encSortKey}
                      direction={encSortDir}
                      onSort={onSortEncounters}
                      align="right"
                      className="px-4 py-3 text-right"
                    />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedEncounters.map((enc) => (
                    <tr key={enc.encounter_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-mono font-bold text-slate-900">
                          {enc.encounter_id}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {enc.encounter_status}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">
                          {enc.patient_name}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {enc.mrn}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <p>{enc.facility_name}</p>
                        <p className="text-[11px] text-slate-400">
                          {enc.patient_class} · {enc.current_location}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <p>{enc.payer_name}</p>
                        <p className="text-[11px] text-slate-400">
                          {enc.plan_name}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded px-2 py-0.5 font-semibold ${
                            enc.authorization_status === 'Approved'
                              ? 'bg-emerald-50 text-emerald-700'
                              : enc.authorization_status === 'Denied'
                                ? 'bg-rose-50 text-rose-700'
                                : 'bg-amber-50 text-amber-800'
                          }`}
                        >
                          {enc.authorization_status || 'Pending'}
                        </span>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {enc.authorization_number || '—'}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEnc(enc);
                            setAuthStatusInput(
                              enc.authorization_status || 'Approved'
                            );
                            setAuthNumInput(enc.authorization_number || '');
                            setEncStatusInput(enc.encounter_status || 'Active');
                          }}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Update Auth
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Full Audit Log */}
      {tab === 'audit' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Search event, actor, accession, details…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
              />
            </div>
            <select
              value={logTier}
              onChange={(e) => setLogTier(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium"
            >
              <option value="ALL">All Tiers</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="ARCHIVE">ARCHIVE</option>
            </select>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
                  <tr>
                    <SortableHeader
                      label="ID"
                      columnKey="id"
                      activeKey={logSortKey}
                      direction={logSortDir}
                      onSort={onSortLogs}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Event Type"
                      columnKey="event_type"
                      activeKey={logSortKey}
                      direction={logSortDir}
                      onSort={onSortLogs}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Actor"
                      columnKey="actor"
                      activeKey={logSortKey}
                      direction={logSortDir}
                      onSort={onSortLogs}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Accession / Record"
                      columnKey="accession"
                      activeKey={logSortKey}
                      direction={logSortDir}
                      onSort={onSortLogs}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Tier"
                      columnKey="tier"
                      activeKey={logSortKey}
                      direction={logSortDir}
                      onSort={onSortLogs}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Details"
                      columnKey="details"
                      activeKey={logSortKey}
                      direction={logSortDir}
                      onSort={onSortLogs}
                      className="px-4 py-2.5"
                    />
                    <SortableHeader
                      label="Time"
                      columnKey="time"
                      activeKey={logSortKey}
                      direction={logSortDir}
                      onSort={onSortLogs}
                      align="right"
                      className="px-4 py-2.5 text-right"
                    />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-4 py-2.5 font-mono text-slate-400">
                        #{l.id}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono font-bold text-slate-800">
                        {l.event_type}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">
                        {l.actor_username || 'system'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-slate-600">
                        {l.accession_number || l.record_id || '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-slate-600">
                        {l.source_tier || l.target_tier
                          ? `${l.source_tier || '—'} → ${l.target_tier || '—'}`
                          : '—'}
                      </td>
                      <td className="max-w-md truncate px-4 py-2.5 text-slate-600">
                        {l.details || '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right text-slate-400">
                        {formatDateTime(l.created_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Edit Clinical User Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Edit User — {editingUser.username}
                </h2>
                <p className="text-xs text-slate-500">
                  Staff ID #{editingUser.id} · Update profile, role, or reset password
                </p>
              </div>
              <button
                type="button"
                disabled={savingUser}
                onClick={() => setEditingUser(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 disabled:opacity-40"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUser} className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Username *
                </label>
                <input
                  required
                  value={editUserForm.username}
                  onChange={(e) =>
                    setEditUserForm({ ...editUserForm, username: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Full Name *
                </label>
                <input
                  required
                  value={editUserForm.full_name}
                  onChange={(e) =>
                    setEditUserForm({
                      ...editUserForm,
                      full_name: e.target.value,
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Role *
                </label>
                <select
                  value={editUserForm.role}
                  onChange={(e) =>
                    setEditUserForm({
                      ...editUserForm,
                      role: e.target.value as UserRole,
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                >
                  <option value="DOCTOR">DOCTOR</option>
                  <option value="RADIOLOGIST">RADIOLOGIST</option>
                  <option value="TECHNOLOGIST">TECHNOLOGIST</option>
                  <option value="SCHEDULING_COORDINATOR">
                    Scheduling Coordinator
                  </option>
                  <option value="ADMIN">ADMIN</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Provider / Tech ID
                  </label>
                  <input
                    value={editUserForm.provider_or_tech_id}
                    onChange={(e) =>
                      setEditUserForm({
                        ...editUserForm,
                        provider_or_tech_id: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Department
                  </label>
                  <input
                    value={editUserForm.department}
                    onChange={(e) =>
                      setEditUserForm({
                        ...editUserForm,
                        department: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  New Password (optional — leave blank to keep current)
                </label>
                <input
                  type="password"
                  value={editUserForm.password}
                  onChange={(e) =>
                    setEditUserForm({
                      ...editUserForm,
                      password: e.target.value,
                    })
                  }
                  placeholder="••••••••"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  disabled={savingUser}
                  onClick={() => setEditingUser(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingUser}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingUser ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
