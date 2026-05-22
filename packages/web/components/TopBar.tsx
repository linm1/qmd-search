/**
 * Application top bar (M6.1).
 *
 * Contains:
 *   - App title
 *   - ReadinessPill
 *   - Failed-file badge (opens FailedFilesModal)
 *   - JobToast placeholder slot
 */

'use client';

import { useChatStore, selectIndexStatus, selectActiveJob } from '../store/chat';
import { ReadinessPill } from './ReadinessPill';

export function TopBar() {
  const indexStatus = useChatStore(selectIndexStatus);
  const activeJob = useChatStore(selectActiveJob);
  const setFailedFilesOpen = useChatStore((s) => s.setFailedFilesOpen);

  const failedCount = indexStatus?.failedFiles ?? 0;

  return (
    <header
      className="fixed inset-x-0 top-0 z-50 flex h-12 items-center gap-3 border-b border-white/10 px-4"
      style={{ backgroundColor: 'var(--color-topbar-bg)', color: 'var(--color-topbar-text)' }}
    >
      {/* Title */}
      <span className="text-sm font-semibold tracking-tight select-none">
        qmd<span className="opacity-50">-</span>search
      </span>

      {/* Divider */}
      <span className="h-4 w-px bg-white/20" aria-hidden="true" />

      {/* Readiness pill */}
      <ReadinessPill />

      {/* Spacer */}
      <div className="flex-1" />

      {/* Failed-files badge */}
      {failedCount > 0 && (
        <button
          type="button"
          onClick={() => setFailedFilesOpen(true)}
          className="flex items-center gap-1.5 rounded-full bg-red-900/60 px-2.5 py-0.5 text-xs font-medium text-red-200 hover:bg-red-800/70 transition-colors"
          title={`${failedCount} file(s) failed to index`}
        >
          <span aria-hidden="true">⚠</span>
          {failedCount} failed
        </button>
      )}

      {/* Active job indicator */}
      {activeJob !== null && (
        <span className="flex items-center gap-1.5 rounded-full bg-amber-900/60 px-2.5 py-0.5 text-xs text-amber-200">
          <span
            className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400"
            aria-hidden="true"
          />
          {activeJob.kind === 'reindex' ? 'Reindexing' : 'Indexing'}
          {activeJob.totalFiles > 0 && (
            <span className="opacity-70">
              {' '}({activeJob.doneFiles}/{activeJob.totalFiles})
            </span>
          )}
        </span>
      )}
    </header>
  );
}
