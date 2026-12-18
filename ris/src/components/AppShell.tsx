'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  CalendarClock,
  ClipboardCheck,
  ClipboardList,
  Database,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  ScanLine,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type { PacsHealthResponse, SessionUser } from '@/lib/types';
import { RoleBadge } from './ClinicalBadges';

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles?: string[];
  badge?: string;
}

const NAV_ITEMS: NavItem[] = [
  { href: '/dashboard', label: 'Executive Dashboard', icon: LayoutDashboard },
  { href: '/patients', label: 'Patient Directory', icon: Users },
  { href: '/orders', label: 'Radiology Orders', icon: ClipboardList },
  {
    href: '/schedule',
    label: 'Scheduling & Arrival',
    icon: CalendarClock,
    badge: 'ADT',
  },
  {
    href: '/worklist',
    label: 'Modality Worklist',
    icon: ScanLine,
    badge: 'MWL',
  },
  { href: '/reports', label: 'Reporting Workstation', icon: FileText },
  {
    href: '/follow-ups',
    label: 'Follow-Up & Close',
    icon: ClipboardCheck,
    badge: 'IFFA',
    roles: ['ADMIN', 'SCHEDULING_COORDINATOR', 'RADIOLOGIST', 'DOCTOR'],
  },
  {
    href: '/pacs',
    label: 'PACS & Archive Manager',
    icon: Database,
    badge: 'DICOM',
  },
  {
    href: '/hl7',
    label: 'HL7 Interfaces',
    icon: Network,
    badge: 'v2.5',
  },
  {
    href: '/admin',
    label: 'Admin & Audit',
    icon: ShieldCheck,
    roles: ['ADMIN'],
  },
];

export function AppShell({
  user,
  children,
}: {
  user: SessionUser;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [pacsHealth, setPacsHealth] = useState<PacsHealthResponse | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/pacs/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: PacsHealthResponse | null) => {
        if (active && data) setPacsHealth(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pathname]);

  const redirectTarget: string | null =
    user.role === 'SCHEDULING_COORDINATOR' &&
    pathname !== '/dashboard' &&
    !pathname.startsWith('/dashboard/') &&
    pathname !== '/patients' &&
    !pathname.startsWith('/patients/') &&
    pathname !== '/schedule' &&
    !pathname.startsWith('/schedule/') &&
    pathname !== '/follow-ups' &&
    !pathname.startsWith('/follow-ups/')
      ? '/schedule'
      : user.role === 'DOCTOR' &&
          (pathname === '/schedule' ||
            pathname.startsWith('/schedule/') ||
            pathname === '/hl7' ||
            pathname.startsWith('/hl7/'))
        ? '/dashboard'
        : user.role === 'TECHNOLOGIST' &&
            (pathname === '/schedule' ||
              pathname.startsWith('/schedule/') ||
              pathname === '/reports' ||
              pathname.startsWith('/reports/') ||
              pathname === '/follow-ups' ||
              pathname.startsWith('/follow-ups/') ||
              pathname === '/hl7' ||
              pathname.startsWith('/hl7/'))
          ? '/dashboard'
          : user.role === 'RADIOLOGIST' &&
              (pathname === '/schedule' ||
                pathname.startsWith('/schedule/') ||
                pathname === '/worklist' ||
                pathname.startsWith('/worklist/') ||
                pathname === '/hl7' ||
                pathname.startsWith('/hl7/'))
            ? '/dashboard'
            : null;

  useEffect(() => {
    if (redirectTarget) {
      router.replace(redirectTarget);
    }
  }, [redirectTarget, router]);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      router.push('/login');
      router.refresh();
    }
  }

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (user.role === 'SCHEDULING_COORDINATOR') {
      return (
        item.href === '/dashboard' ||
        item.href === '/patients' ||
        item.href === '/schedule' ||
        item.href === '/follow-ups'
      );
    }
    if (user.role === 'DOCTOR') {
      return (
        item.href !== '/schedule' &&
        item.href !== '/hl7' &&
        (!item.roles || item.roles.includes(user.role))
      );
    }
    if (user.role === 'TECHNOLOGIST') {
      return (
        item.href !== '/schedule' &&
        item.href !== '/reports' &&
        item.href !== '/hl7' &&
        (!item.roles || item.roles.includes(user.role))
      );
    }
    if (user.role === 'RADIOLOGIST') {
      return (
        item.href !== '/schedule' &&
        item.href !== '/worklist' &&
        item.href !== '/hl7' &&
        (!item.roles || item.roles.includes(user.role))
      );
    }
    return !item.roles || item.roles.includes(user.role);
  });

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-100">
      <div className="flex h-16 items-center gap-3 border-b border-slate-800 px-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-600 text-white shadow-sm">
          <Activity className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-bold tracking-tight text-white">
            MetroHealth RIS
          </p>
          <p className="truncate text-[11px] font-medium text-slate-400">
            Orthanc Dual-Tier PACS
          </p>
        </div>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        <p className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
          Clinical Modules
        </p>
        {visibleNav.map((item) => {
          const isActive =
            pathname === item.href || pathname.startsWith(`${item.href}/`);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setSidebarOpen(false)}
              className={`group flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                isActive
                  ? 'bg-sky-600 text-white shadow-sm'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-3">
                <Icon
                  className={`h-4 w-4 ${
                    isActive
                      ? 'text-white'
                      : 'text-slate-400 group-hover:text-sky-400'
                  }`}
                />
                {item.label}
              </span>
              {item.badge && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    isActive
                      ? 'bg-sky-500/40 text-white'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* PACS Connectivity summary in sidebar footer */}
      <div className="border-t border-slate-800 p-4">
        <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
          Orthanc PACS Nodes
        </p>
        <div className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between rounded bg-slate-800/70 px-2.5 py-1.5">
            <span className="flex items-center gap-2 text-slate-300">
              <span
                className={`h-2 w-2 rounded-full ${
                  pacsHealth?.active.online
                    ? 'bg-emerald-400'
                    : pacsHealth
                      ? 'bg-amber-400'
                      : 'bg-slate-500'
                }`}
              />
              Active (:8042)
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {pacsHealth?.active.online
                ? `${pacsHealth.active.studyCount ?? 0} st`
                : pacsHealth
                  ? 'Offline'
                  : '…'}
            </span>
          </div>
          <div className="flex items-center justify-between rounded bg-slate-800/70 px-2.5 py-1.5">
            <span className="flex items-center gap-2 text-slate-300">
              <span
                className={`h-2 w-2 rounded-full ${
                  pacsHealth?.archive.online
                    ? 'bg-emerald-400'
                    : pacsHealth
                      ? 'bg-amber-400'
                      : 'bg-slate-500'
                }`}
              />
              Archive (:8043)
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {pacsHealth?.archive.online
                ? `${pacsHealth.archive.studyCount ?? 0} st`
                : pacsHealth
                  ? 'Offline'
                  : '…'}
            </span>
          </div>
        </div>
      </div>

      {/* Signed-in Clinician Profile */}
      <div className="border-t border-slate-800 bg-slate-950/50 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">
              {user.full_name}
            </p>
            <p className="truncate text-xs text-slate-400">
              {user.department || 'Clinical Staff'}
              {user.provider_or_tech_id ? ` · ${user.provider_or_tech_id}` : ''}
            </p>
            <div className="mt-1.5">
              <RoleBadge role={user.role} />
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            title="Sign out"
            className="rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-300 transition hover:bg-slate-700 hover:text-white disabled:opacity-50"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/60"
            onClick={() => setSidebarOpen(false)}
          />
          <div className="relative z-50 w-64 max-w-xs">
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="absolute right-3 top-4 rounded-md p-1 text-slate-400 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="hidden font-semibold text-slate-700 sm:inline">
                METRO_HOSP_RIS
              </span>
              <span className="hidden text-slate-300 sm:inline">/</span>
              <span className="font-medium capitalize text-slate-700">
                {pathname.replace('/', '') || 'dashboard'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs md:flex">
              <span className="font-medium text-slate-600">Signed in as</span>
              <span className="font-semibold text-slate-900">
                {user.full_name}
              </span>
              <RoleBadge role={user.role} />
            </div>
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6">
          {redirectTarget ? (
            <div className="flex min-h-[40vh] items-center justify-center text-sm text-slate-500">
              {redirectTarget === '/schedule'
                ? 'Redirecting to Scheduling & Arrival…'
                : 'Redirecting to Executive Dashboard…'}
            </div>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}
