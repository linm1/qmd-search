/**
 * First-load readiness overlay (M6.4).
 *
 * Renders a full-page loading screen when the system is starting up.
 * Disappears once readiness transitions to 'ready' or 'empty' (usable states).
 */

'use client';

import { useChatStore, selectReadiness, selectIndexStatus } from '../store/chat';

const USABLE_STATES = new Set(['ready', 'empty']);

export function ModelLoader() {
  const readiness = useChatStore(selectReadiness);
  const indexStatus = useChatStore(selectIndexStatus);

  if (USABLE_STATES.has(readiness) || readiness === 'error' || readiness === 'stale') {
    // Not blocked — render nothing
    return null;
  }

  const isWarming = readiness === 'warming';

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-(--color-surface)/95 backdrop-blur-sm"
      role="status"
      aria-live="polite"
      aria-label="System loading"
    >
      {/* Spinner */}
      <span className="h-10 w-10 animate-spin rounded-full border-4 border-(--color-border) border-t-(--color-accent)" />

      <div className="text-center">
        <p className="text-sm font-medium text-(--color-text)">
          {isWarming ? 'Warming up embedding model…' : 'Connecting to qmd-search…'}
        </p>
        {isWarming && (
          <p className="mt-1 text-xs text-(--color-text-muted)">
            First load may take 30–60 s while the model downloads.
          </p>
        )}
        {indexStatus?.modelIds?.embed && (
          <p className="mt-2 text-[10px] font-mono text-(--color-text-muted)">
            model: {indexStatus.modelIds.embed}
          </p>
        )}
      </div>
    </div>
  );
}
