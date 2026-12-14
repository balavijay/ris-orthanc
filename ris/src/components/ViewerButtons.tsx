'use client';

import React from 'react';
import { ExternalLink, Eye, MonitorPlay } from 'lucide-react';
import type { PacsTier, ViewerUrls } from '@/lib/types';

export function ViewerButtons({
  pacsTier,
  viewerUrls,
  compact = false,
  showExplorer = false,
}: {
  pacsTier: PacsTier | string | null | undefined;
  viewerUrls?: ViewerUrls | null;
  compact?: boolean;
  showExplorer?: boolean;
}) {
  if (!pacsTier || pacsTier === 'NONE' || !viewerUrls?.persistentViewerUrl) {
    return (
      <span className="text-xs italic text-slate-400">
        No DICOM study
      </span>
    );
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <a
        href={viewerUrls.persistentViewerUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={`Open in PersistentVision DICOM Viewer (${pacsTier})`}
        className={`inline-flex items-center gap-1 rounded-md bg-sky-600 font-semibold text-white shadow-sm transition hover:bg-sky-700 ${
          compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs'
        }`}
      >
        <Eye className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
        PersistentVision
      </a>
      {viewerUrls.ohifViewerUrl && (
        <a
          href={viewerUrls.ohifViewerUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={`Open in OHIF Viewer (${pacsTier})`}
          className={`inline-flex items-center gap-1 rounded-md bg-slate-800 font-semibold text-white shadow-sm transition hover:bg-slate-900 ${
            compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs'
          }`}
        >
          <MonitorPlay className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          OHIF
        </a>
      )}
      {showExplorer && viewerUrls.explorerUrl && (
        <a
          href={viewerUrls.explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={`Open in Orthanc Explorer 2 (${pacsTier})`}
          className={`inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white font-medium text-slate-700 transition hover:bg-slate-50 ${
            compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs'
          }`}
        >
          <ExternalLink className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          OE2
        </a>
      )}
    </div>
  );
}
