/**
 * Single-job progress toast (M6.4).
 *
 * Shows the active indexing job with a progress bar. Shows queued count when
 * additional jobs are waiting. Dismisses automatically when the job finishes.
 */

'use client';

import { useChatStore, selectActiveJob } from '../store/chat';

export function JobToast() {
  const activeJob = useChatStore(selectActiveJob);
  const queuedJobCount = useChatStore((s) => s.queuedJobCount);

  if (activeJob === null) return null;

  const isRunning = activeJob.status === 'running';
  const isQueued = activeJob.status === 'queued';
  const isFailed = activeJob.status === 'failed';

  const progress =
    activeJob.totalFiles > 0
      ? Math.min(1, activeJob.doneFiles / activeJob.totalFiles)
      : null;

  const statusLabel =
    isFailed ? 'Failed' :
    isQueued ? 'Queued' :
    isRunning ? 'Running' : activeJob.status;

  const kindLabel =
    activeJob.kind === 'reindex' ? 'Reindex' : 'Incremental index';

  return (
    <div
      className="fixed bottom-4 right-4 z-50 w-72 rounded-xl border border-(--color-border) bg-white shadow-lg p-3 flex flex-col gap-2"
      role="status"
      aria-live="polite"
      aria-label={`Job status: ${statusLabel}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-(--color-text)">
          {kindLabel}
        </span>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
            isFailed
              ? 'bg-(--color-pill-error-bg) text-(--color-pill-error-text)'
              : isRunning
              ? 'bg-(--color-pill-loading-bg) text-(--color-pill-loading-text)'
              : 'bg-(--color-surface-alt) text-(--color-text-muted)'
          }`}
        >
          {statusLabel}
        </span>
      </div>

      {/* Progress bar */}
      {progress !== null && !isFailed && (
        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-(--color-surface-alt)">
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-(--color-accent) transition-all duration-500"
            style={{ width: `${Math.round(progress * 100)}%` }}
            aria-valuenow={Math.round(progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            role="progressbar"
          />
        </div>
      )}

      {/* File counts */}
      {activeJob.totalFiles > 0 && (
        <p className="text-[10px] text-(--color-text-muted)">
          {activeJob.doneFiles} / {activeJob.totalFiles} files
          {activeJob.currentFile !== null && (
            <span className="block truncate" title={activeJob.currentFile}>
              {activeJob.currentFile.split('/').pop()}
            </span>
          )}
        </p>
      )}

      {/* Queued count badge */}
      {queuedJobCount > 0 && (
        <p className="text-[10px] text-(--color-text-muted)">
          +{queuedJobCount} more job{queuedJobCount !== 1 ? 's' : ''} queued
        </p>
      )}
    </div>
  );
}
