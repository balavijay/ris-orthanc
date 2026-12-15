'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CalendarClock,
  Lock,
  ScanLine,
  ShieldCheck,
  Stethoscope,
  User,
  UserCheck,
} from 'lucide-react';
import type { UserRole } from '@/lib/types';

interface LoginPersonaUser {
  id: number;
  username: string;
  full_name: string;
  role: UserRole;
  provider_or_tech_id: string | null;
  department: string | null;
  demo_password: string | null;
}

interface RoleMeta {
  label: string;
  badgeColor: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const ROLE_META: Record<UserRole, RoleMeta> = {
  RADIOLOGIST: {
    label: 'RADIOLOGIST',
    badgeColor: 'bg-sky-700 text-white',
    description:
      'Read studies, sign reports, launch PersistentVision/OHIF, manage PACS tiering',
    icon: Activity,
  },
  DOCTOR: {
    label: 'DOCTOR',
    badgeColor: 'bg-emerald-700 text-white',
    description:
      'Place imaging orders, review patient history & finalized reports',
    icon: Stethoscope,
  },
  TECHNOLOGIST: {
    label: 'TECHNOLOGIST',
    badgeColor: 'bg-indigo-700 text-white',
    description:
      'Execute Modality Worklist, verify safety screening, upload DICOMs & complete exams',
    icon: ScanLine,
  },
  ADMIN: {
    label: 'ADMIN',
    badgeColor: 'bg-slate-800 text-white',
    description:
      'Full system access, user management, Verified PACS Move & audit logs',
    icon: ShieldCheck,
  },
  SCHEDULING_COORDINATOR: {
    label: 'Scheduling Coordinator',
    badgeColor: 'bg-teal-700 text-white',
    description:
      'Manage Scheduling & Arrival desk, book modality slots & check in patients',
    icon: CalendarClock,
  },
};

export default function LoginPage() {
  const router = useRouter();
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [personas, setPersonas] = useState<LoginPersonaUser[]>([]);
  const [personasLoading, setPersonasLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/personas', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { users?: LoginPersonaUser[] } | null) => {
        if (active && Array.isArray(data?.users)) {
          setPersonas(data.users);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setPersonasLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function submitCredentials(userVal: string, passVal: string) {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: userVal, password: passVal }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Authentication failed');
        setLoading(false);
        return;
      }
      const nextPath =
        data.user?.role === 'SCHEDULING_COORDINATOR'
          ? '/schedule'
          : '/dashboard';
      router.push(nextPath);
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reach RIS server'
      );
      setLoading(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    submitCredentials(username, password);
  }

  function handleQuickFill(persona: LoginPersonaUser, autoLogin = false) {
    setUsername(persona.username);
    setError(null);
    if (persona.demo_password) {
      setPassword(persona.demo_password);
      if (autoLogin) {
        submitCredentials(persona.username, persona.demo_password);
      }
    } else {
      setPassword('');
      passwordInputRef.current?.focus();
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-900 lg:flex-row">
      {/* Left Brand / Clinical Overview Panel */}
      <div className="flex flex-col justify-between bg-gradient-to-br from-slate-900 via-slate-900 to-sky-950 p-8 text-white lg:w-5/12 lg:p-12">
        <div>
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-600 shadow-lg shadow-sky-900/50">
              <Activity className="h-6 w-6 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight">
                MetroHealth RIS / PACS
              </h1>
              <p className="text-xs font-medium text-sky-300">
                Clinical Radiology Information & Orthanc Archive Portal
              </p>
            </div>
          </div>

          <div className="mt-10 space-y-5">
            <h2 className="text-2xl font-bold leading-snug text-white sm:text-3xl">
              Unified Imaging Workflow & Dual-Tier Orthanc PACS
            </h2>
            <p className="text-sm leading-relaxed text-slate-300">
              Manage longitudinal patient records, 76-field HL7/DICOM radiology
              orders, Modality Worklist (MWL) safety checks, structured
              radiologist sign-offs, and verified transfers between{' '}
              <span className="font-semibold text-cyan-300">
                Orthanc Active (:8042)
              </span>{' '}
              and{' '}
              <span className="font-semibold text-violet-300">
                Orthanc Archive (:8043)
              </span>
              .
            </p>
          </div>

          <div className="mt-8 grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg border border-slate-800 bg-slate-800/40 p-3.5">
              <p className="font-semibold text-cyan-300">Active PACS Tier</p>
              <p className="mt-1 text-slate-400">
                ORTHANC_ACTIVE · Ports 8042 / 4242 · Uncompressed diagnostic
                cache + PersistentVision/OHIF
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-800/40 p-3.5">
              <p className="font-semibold text-violet-300">Archive PACS Tier</p>
              <p className="mt-1 text-slate-400">
                ORTHANC_ARCHIVE · Ports 8043 / 4243 · Compressed long-term
                retention
              </p>
            </div>
          </div>
        </div>

        <div className="mt-10 border-t border-slate-800 pt-5 text-xs text-slate-400">
          METRO_HOSP_MPI · HIPAA-Aligned Role-Based Access Control · SQLite +
          DICOMweb
        </div>
      </div>

      {/* Right Login + All Clinical Users Directory */}
      <div className="flex flex-1 items-center justify-center bg-slate-50 p-6 sm:p-10">
        <div className="w-full max-w-2xl space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
            <div className="mb-6">
              <h2 className="text-xl font-bold text-slate-900">
                Clinician Sign In
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Enter your RIS credentials or select any clinical account below.
              </p>
            </div>

            {error && (
              <div className="mb-5 flex items-center gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleFormSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="username"
                  className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-700"
                >
                  Username
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    id="username"
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="e.g. radiologist"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="password"
                  className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-700"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    ref={passwordInputRef}
                    id="password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 disabled:opacity-50"
              >
                {loading ? 'Signing in…' : 'Sign In to RIS Portal'}
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          </div>

          {/* All Database Users Cards */}
          <div>
            <div className="mb-3 flex items-center justify-between">
              <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                <UserCheck className="h-3.5 w-3.5 text-sky-600" />
                All Clinical Users ({personasLoading ? '…' : personas.length})
              </p>
              <span className="text-[11px] text-slate-400">
                Click card to fill · Click Sign In to launch
              </span>
            </div>

            {personasLoading ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="h-32 animate-pulse rounded-xl border border-slate-200 bg-white/70 p-3.5"
                  />
                ))}
              </div>
            ) : personas.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
                No user accounts found in RIS database. Sign in manually above.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {personas.map((p) => {
                  const meta = ROLE_META[p.role] || ROLE_META.DOCTOR;
                  const Icon = meta.icon;
                  const selected = username === p.username;
                  const deptLine = [p.department, p.provider_or_tech_id]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <div
                      key={p.id}
                      onClick={() => handleQuickFill(p, false)}
                      className={`cursor-pointer rounded-xl border bg-white p-3.5 transition ${
                        selected
                          ? 'border-sky-600 ring-2 ring-sky-600/20'
                          : 'border-slate-200 hover:border-slate-300 hover:shadow-sm'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                            <Icon className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-bold text-slate-900">
                              {p.full_name}
                            </p>
                            <p className="truncate text-[11px] text-slate-500">
                              {deptLine || 'Clinical Staff'}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${meta.badgeColor}`}
                        >
                          {meta.label}
                        </span>
                      </div>
                      <p className="mt-2 text-xs text-slate-600">
                        {meta.description}
                      </p>
                      <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2">
                        <code className="truncate text-[11px] text-slate-500">
                          {p.demo_password
                            ? `${p.username} / ${p.demo_password}`
                            : `${p.username} · custom password`}
                        </code>
                        <button
                          type="button"
                          disabled={loading}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleQuickFill(p, Boolean(p.demo_password));
                          }}
                          className="shrink-0 rounded bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-100"
                        >
                          {p.demo_password ? 'Sign In →' : 'Use Account'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
