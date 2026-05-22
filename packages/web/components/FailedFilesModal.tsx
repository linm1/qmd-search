/**
 * Failed-files badge and modal (M6.4).
 *
 * Uses /index/status recentFailures list. Opened via the TopBar badge.
 * Closing sets failedFilesOpen to false in the store.
 */

'use client';

import { useEffect, useRef } from 'react';

import {
  useChatStore,
  selectFailedFilesOpen,
  selectIndexStatus,
} from '../store/chat';

export function FailedFilesModal() {
  const open = useChatStore(selectFailedFilesOpen);
  const indexStatus = useChatStore(selectIndexStatus);
  const setFailedFilesOpen = useChatStore((s) => s.setFailedFilesOpen);

  const dialogRef = useRef<HTMLDialogElement>(null);

  // Keep the native <dialog> in sync with the store
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      el.showModal();
    } else {
      el.close();
    }
  }, [open]);

  // Sync native close (Escape key) back to the store
  const handleClose = () => setFailedFilesOpen(false);

  const failures = indexStatus?.recentFailures ?? [];

  return (
    <dialog
      ref={dialogRef}
      onClose={handleClose}
      className="w-full max-w-lg rounded-xl border border-(--color-border) bg-white p-0 shadow-xl backdrop:bg-black/40 open:flex open:flex-col"
      aria-labelledby="failed-files-title"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-(--color-border) px-5 py-3">
        <h2 id="failed-files-title" className="text-sm font-semibold text-(--color-text)">
          Failed files ({failures.length})
        </h2>
        <button
          type="button"
          onClick={() => setFailedFilesOpen(false)}
          className="rounded p-1 text-(--color-text-muted) hover:text-(--color-text) hover:bg-(--color-surface-alt) transition-colors"
          aria-label="Close modal"
        >
          <svg viewBox="0 0 16 16" fill="none" className="h-4 w-4" aria-hidden="true">
            <path
              d="M4 4l8 8M12 4l-8 8"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        {failures.length === 0 ? (
          <p className="px-5 py-6 text-sm text-(--color-text-muted) text-center">
            No recent failures.
          </p>
        ) : (
          <ul className="divide-y divide-(--color-border)">
            {failures.map((f) => (
              <li key={f.path} className="flex flex-col gap-1 px-5 py-3">
                <p
                  className="truncate text-xs font-medium text-(--color-text)"
                  title={f.path}
                >
                  {f.path.replace(/\\/g, '/').split('/').slice(-4).join('/')}
                </p>
                <p className="text-xs text-(--color-danger) line-clamp-2">{f.error}</p>
                <p className="text-[10px] text-(--color-text-muted)">
                  {new Date(f.when).toLocaleString()}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Footer */}
      <div className="border-t border-(--color-border) px-5 py-3">
        <button
          type="button"
          onClick={() => setFailedFilesOpen(false)}
          className="rounded-lg bg-(--color-surface-alt) px-3 py-1.5 text-xs font-medium text-(--color-text) hover:bg-(--color-border) transition-colors"
        >
          Close
        </button>
      </div>
    </dialog>
  );
}
