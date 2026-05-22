/**
 * Main search input with submit and history navigation (M6.3).
 *
 * - Submits query on Enter or click of the up-arrow button
 * - Up-arrow button is disabled when history is empty
 * - Debounce is not applied on submit (only on live filtering if needed later)
 */

'use client';

import { useRef, KeyboardEvent } from 'react';

import { useChatStore, selectHistory, selectSearchStatus, selectSearchError } from '../store/chat';
import { useSearch } from '../lib/hooks/useSearch';

export function QueryBox() {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const history = useChatStore(selectHistory);
  const searchStatus = useChatStore(selectSearchStatus);
  const searchError = useChatStore(selectSearchError);
  const setQuery = useChatStore((s) => s.setQuery);
  const storeQuery = useChatStore((s) => s.query);

  const { submit, isSearching } = useSearch();

  const historyIndex = useRef(-1);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit(inputRef.current?.value ?? '');
      return;
    }

    // Up-arrow navigates history when cursor is at the beginning of the input
    if (e.key === 'ArrowUp' && history.length > 0) {
      const el = inputRef.current;
      if (!el) return;
      const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
      if (!atStart && historyIndex.current === -1) return;

      const nextIndex = Math.min(historyIndex.current + 1, history.length - 1);
      historyIndex.current = nextIndex;
      const historicQuery = history[nextIndex]?.query ?? '';
      setQuery(historicQuery);
      if (el) {
        el.value = historicQuery;
        // Move cursor to end asynchronously so browser doesn't reset it
        requestAnimationFrame(() => {
          el.selectionStart = historicQuery.length;
          el.selectionEnd = historicQuery.length;
        });
      }
    }

    // Down-arrow exits history navigation
    if (e.key === 'ArrowDown' && historyIndex.current >= 0) {
      const nextIndex = historyIndex.current - 1;
      historyIndex.current = nextIndex;
      const q = nextIndex >= 0 ? (history[nextIndex]?.query ?? '') : storeQuery;
      if (inputRef.current) {
        inputRef.current.value = q;
      }
    }
  };

  const handleSubmit = () => {
    historyIndex.current = -1;
    void submit(inputRef.current?.value ?? '');
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="relative flex items-end gap-2 rounded-xl border border-(--color-border) bg-white shadow-sm focus-within:border-(--color-accent) focus-within:ring-1 focus-within:ring-(--color-accent)/30 transition-shadow">
        <textarea
          ref={inputRef}
          rows={1}
          defaultValue={storeQuery}
          placeholder="Ask a question or search your documents…"
          disabled={isSearching}
          onKeyDown={handleKeyDown}
          onChange={(e) => setQuery(e.target.value)}
          className="flex-1 resize-none bg-transparent px-4 py-3 text-sm leading-6 placeholder:text-(--color-text-muted) focus:outline-none disabled:opacity-50"
          style={{
            // Auto-grow up to ~6 lines
            overflowY: 'auto',
            maxHeight: '9rem',
          }}
          aria-label="Search query"
        />

        {/* Submit / history-up button */}
        <button
          type="button"
          onClick={handleSubmit}
          disabled={isSearching || history.length === 0}
          title={history.length === 0 ? 'No history yet' : 'Submit (Enter)'}
          className="mb-2 mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-(--color-accent) text-white hover:bg-(--color-accent-hover) disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          aria-label="Submit search"
        >
          {isSearching ? (
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
          ) : (
            <svg
              viewBox="0 0 16 16"
              fill="none"
              className="h-4 w-4"
              aria-hidden="true"
            >
              <path
                d="M8 12V4M4 8l4-4 4 4"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>
      </div>

      {/* Error message */}
      {searchStatus === 'error' && searchError !== null && (
        <p className="text-xs text-(--color-danger) px-1" role="alert">
          {searchError}
        </p>
      )}
    </div>
  );
}
