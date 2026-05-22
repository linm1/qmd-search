/**
 * Answer column shell (M6.5).
 *
 * In M6 this is search-only: no generation is active. The component:
 *   - Shows a no-WebGPU banner when browser-side generation is unavailable
 *   - Renders the latest history turn answer (null in M6, placeholder)
 *   - Provides the structural slot that M7 will fill with streaming content
 *
 * State is read exclusively from the store — no local duplicate state.
 */

'use client';

import {
  useChatStore,
  selectHistory,
  selectWebGpuUnavailable,
  selectSearchStatus,
} from '../store/chat';

// ---------------------------------------------------------------------------
// No-WebGPU banner
// ---------------------------------------------------------------------------

function NoWebGpuBanner() {
  return (
    <div
      className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800"
      role="note"
      aria-label="WebGPU unavailable"
    >
      <p className="font-medium">Browser-side generation unavailable</p>
      <p className="mt-0.5 text-amber-700">
        WebGPU is not supported in this browser. Search-only mode is active —
        results are shown but answers will not be generated until M7 lands.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Answer placeholder (M6 — M7 will replace this with streaming content)
// ---------------------------------------------------------------------------

interface AnswerPlaceholderProps {
  query: string;
  answer: string | null;
}

function AnswerPlaceholder({ query, answer }: AnswerPlaceholderProps) {
  if (answer !== null) {
    // M7 will stream real content here
    return (
      <div className="rounded-lg border border-(--color-border) bg-white p-4">
        <p className="text-sm text-(--color-text) whitespace-pre-wrap">{answer}</p>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-(--color-border) bg-(--color-surface-alt)/50 py-10 text-(--color-text-muted)"
      aria-label="Answer placeholder"
    >
      <svg viewBox="0 0 24 24" fill="none" className="h-8 w-8 opacity-30" aria-hidden="true">
        <path
          d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2Zm1 15h-2v-2h2v2Zm0-4h-2V7h2v6Z"
          fill="currentColor"
        />
      </svg>
      <p className="text-sm">Answer generation coming in M7</p>
      <p className="text-xs text-center max-w-52">
        Search-only mode is active. Sources are shown in the left panel.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AnswerArea
// ---------------------------------------------------------------------------

export function AnswerArea() {
  const history = useChatStore(selectHistory);
  const webGpuUnavailable = useChatStore(selectWebGpuUnavailable);
  const searchStatus = useChatStore(selectSearchStatus);

  const latestTurn = history[0] ?? null;

  return (
    <section
      className="flex flex-col gap-4"
      aria-label="Answer area"
    >
      {/* WebGPU banner — shown when detected unavailable */}
      {webGpuUnavailable && <NoWebGpuBanner />}

      {/* Searching skeleton */}
      {searchStatus === 'searching' && (
        <div className="flex flex-col gap-2" aria-busy="true">
          <div className="h-4 w-3/4 animate-pulse rounded bg-(--color-surface-alt)" />
          <div className="h-4 w-full animate-pulse rounded bg-(--color-surface-alt)" />
          <div className="h-4 w-5/6 animate-pulse rounded bg-(--color-surface-alt)" />
        </div>
      )}

      {/* Latest answer (null in M6) */}
      {searchStatus !== 'searching' && latestTurn !== null && (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-(--color-text-muted)">
            Query: <span className="text-(--color-text)">{latestTurn.query}</span>
          </p>
          <AnswerPlaceholder
            query={latestTurn.query}
            answer={latestTurn.answer}
          />
          <p className="text-[10px] text-(--color-text-muted) text-right">
            {latestTurn.timingMs}ms
          </p>
        </div>
      )}

      {/* Empty state */}
      {searchStatus !== 'searching' && latestTurn === null && (
        <div className="flex flex-col items-center justify-center gap-2 py-16 text-(--color-text-muted)">
          <p className="text-sm">Ask a question to get started</p>
          <p className="text-xs text-center max-w-48">
            Results and source citations will appear here after your first search.
          </p>
        </div>
      )}
    </section>
  );
}
