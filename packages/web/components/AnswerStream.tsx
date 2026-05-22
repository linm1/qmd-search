/**
 * Streaming answer display with citation rendering (M7.3 / M7.4).
 *
 * Renders the answer in three states:
 *   - generating: shows streamed tokens incrementally with a cursor
 *   - done: renders the linted answer with cited/invalid markers
 *   - error: shows an error message
 *   - idle / no turn: shows an empty call-to-action
 *
 * This component replaces the M6 AnswerPlaceholder.
 */

'use client';

import { useMemo } from 'react';

import { lintCitations, type LintSegment } from '../lib/citations';
import {
  useChatStore,
  selectHistory,
  selectWebGpuUnavailable,
  selectSearchStatus,
  selectGenerationStatus,
  selectGenerationError,
  selectStreamingAnswer,
} from '../store/chat';

// ---------------------------------------------------------------------------
// Sub-component: No-WebGPU banner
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
        results are shown but answers cannot be generated locally.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-component: Generating skeleton with streaming tokens
// ---------------------------------------------------------------------------

interface StreamingViewProps {
  text: string;
}

function StreamingView({ text }: StreamingViewProps) {
  return (
    <div
      className="rounded-lg border border-(--color-border) bg-white p-4"
      aria-live="polite"
      aria-label="Generating answer"
      aria-busy="true"
    >
      <p className="text-sm text-(--color-text) whitespace-pre-wrap leading-relaxed">
        {text}
        <span className="ml-0.5 inline-block h-3.5 w-0.5 animate-pulse bg-(--color-accent)" aria-hidden="true" />
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-component: Citation segment renderer
// ---------------------------------------------------------------------------

function CitationSegments({ segments }: { segments: LintSegment[] }) {
  return (
    <>
      {segments.map((seg, i) => {
        const key = `${seg.kind}:${seg.value.slice(0, 20)}:${i}`;
        if (seg.kind === 'text') {
          return <span key={key}>{seg.value}</span>;
        }
        if (seg.kind === 'cite') {
          return (
            <span
              key={key}
              className="inline-flex items-center justify-center rounded bg-(--color-accent)/10 px-1 text-[10px] font-semibold text-(--color-accent) mx-0.5"
              title={`Source ${seg.index}`}
            >
              {seg.value}
            </span>
          );
        }
        // invalid — strike through
        return (
          <span
            key={key}
            className="line-through text-(--color-text-muted) mx-0.5"
            title={`Invalid citation ${seg.index}`}
          >
            {seg.value}
          </span>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------------------
// Sub-component: Low-grounding warning badge
// ---------------------------------------------------------------------------

function LowGroundingBadge() {
  return (
    <div
      className="flex items-center gap-1.5 rounded border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800"
      role="alert"
      aria-label="Low grounding warning"
    >
      <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
        <path d="M8 2l6 12H2L8 2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M8 6v4M8 11.5v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <span>This answer has limited source grounding — verify before relying on it.</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-component: Completed answer view
// ---------------------------------------------------------------------------

interface DoneViewProps {
  answer: string;
  sourceCount: number;
  lowGrounding: boolean;
}

function DoneView({ answer, sourceCount, lowGrounding }: DoneViewProps) {
  const { segments } = useMemo(
    () => lintCitations(answer, sourceCount),
    [answer, sourceCount],
  );

  return (
    <div className="flex flex-col gap-2">
      {lowGrounding && <LowGroundingBadge />}
      <div
        className="rounded-lg border border-(--color-border) bg-white p-4"
        aria-label="Generated answer"
      >
        <p className="text-sm text-(--color-text) whitespace-pre-wrap leading-relaxed">
          <CitationSegments segments={segments} />
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AnswerStream — main export
// ---------------------------------------------------------------------------

export function AnswerStream() {
  const history = useChatStore(selectHistory);
  const webGpuUnavailable = useChatStore(selectWebGpuUnavailable);
  const searchStatus = useChatStore(selectSearchStatus);
  const generationStatus = useChatStore(selectGenerationStatus);
  const generationError = useChatStore(selectGenerationError);
  const streamingAnswer = useChatStore(selectStreamingAnswer);

  const latestTurn = history[0] ?? null;

  return (
    <section className="flex flex-col gap-4" aria-label="Answer area">
      {/* WebGPU banner */}
      {webGpuUnavailable && <NoWebGpuBanner />}

      {/* Search skeleton */}
      {searchStatus === 'searching' && (
        <div className="flex flex-col gap-2" aria-busy="true">
          <div className="h-4 w-3/4 animate-pulse rounded bg-(--color-surface-alt)" />
          <div className="h-4 w-full animate-pulse rounded bg-(--color-surface-alt)" />
          <div className="h-4 w-5/6 animate-pulse rounded bg-(--color-surface-alt)" />
        </div>
      )}

      {/* Generation error */}
      {generationStatus === 'error' && generationError !== null && (
        <div
          className="rounded border border-(--color-danger)/30 bg-(--color-danger)/5 px-3 py-2 text-xs text-(--color-danger)"
          role="alert"
        >
          Generation failed: {generationError}
        </div>
      )}

      {/* Streaming view */}
      {generationStatus === 'generating' && (
        <div className="flex flex-col gap-2">
          {latestTurn !== null && (
            <p className="text-xs font-medium text-(--color-text-muted)">
              Query: <span className="text-(--color-text)">{latestTurn.query}</span>
            </p>
          )}
          <StreamingView text={streamingAnswer} />
        </div>
      )}

      {/* Completed answer */}
      {searchStatus !== 'searching' &&
        generationStatus === 'done' &&
        latestTurn !== null &&
        latestTurn.answer !== null && (
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-(--color-text-muted)">
              Query: <span className="text-(--color-text)">{latestTurn.query}</span>
            </p>
            <DoneView
              answer={latestTurn.answer}
              sourceCount={latestTurn.chunks.length}
              lowGrounding={latestTurn.lowGrounding}
            />
            <p className="text-[10px] text-(--color-text-muted) text-right">
              {latestTurn.timingMs}ms
            </p>
          </div>
        )}

      {/* Empty state — no turn yet */}
      {searchStatus !== 'searching' &&
        generationStatus !== 'generating' &&
        generationStatus !== 'done' &&
        latestTurn === null && (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-(--color-text-muted)">
            <p className="text-sm">Ask a question to get started</p>
            <p className="text-xs text-center max-w-48">
              Results and source citations will appear here after your first search.
            </p>
          </div>
        )}

      {/* Idle state after search but before generation — show nothing special */}
    </section>
  );
}
