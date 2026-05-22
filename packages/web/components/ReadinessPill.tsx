/**
 * Small badge that reflects sidecar + index readiness (M6.1 / M6.4).
 */

'use client';

import { useChatStore, selectReadiness } from '../store/chat';

const LABELS: Record<string, string> = {
  loading: 'Loading…',
  ready: 'Ready',
  warming: 'Warming up',
  empty: 'Empty index',
  stale: 'Stale index',
  error: 'Offline',
};

const CLASSES: Record<string, string> = {
  loading: 'bg-(--color-pill-loading-bg) text-(--color-pill-loading-text)',
  ready: 'bg-(--color-pill-ready-bg) text-(--color-pill-ready-text)',
  warming: 'bg-(--color-pill-loading-bg) text-(--color-pill-loading-text)',
  empty: 'bg-(--color-pill-loading-bg) text-(--color-pill-loading-text)',
  stale: 'bg-(--color-pill-error-bg) text-(--color-pill-error-text)',
  error: 'bg-(--color-pill-error-bg) text-(--color-pill-error-text)',
};

export function ReadinessPill() {
  const readiness = useChatStore(selectReadiness);
  const label = LABELS[readiness] ?? readiness;
  const cls = CLASSES[readiness] ?? '';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${cls}`}
      title={`System status: ${label}`}
    >
      <span
        className="inline-block h-1.5 w-1.5 rounded-full bg-current opacity-70"
        aria-hidden="true"
      />
      {label}
    </span>
  );
}
