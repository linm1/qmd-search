/**
 * Main search page (M6.1 / M6.3 / M6.5 / M7).
 *
 * Desktop: two-column layout (answer left, sources right)
 * Mobile:  single-column (query → answer → sources stacked)
 *
 * All search state lives in the Zustand store — no duplicate useState here.
 * M7 generation is triggered automatically after each successful search.
 */

'use client';

import { useEffect, useRef } from 'react';

import { AnswerStream } from '../components/AnswerStream';
import { FilterBar } from '../components/FilterBar';
import { SourceSidebar } from '../components/SourceSidebar';
import { QueryBox } from '../components/QueryBox';
import { generate } from '../lib/generate';
import { isLowGrounding, lintCitations } from '../lib/citations';
import {
  useChatStore,
  selectHistory,
  selectWebGpuUnavailable,
  selectSearchStatus,
  selectGenerationStatus,
} from '../store/chat';

// ---------------------------------------------------------------------------
// Generation orchestration hook
// ---------------------------------------------------------------------------

function useGenerationOrchestrator() {
  const history = useChatStore(selectHistory);
  const webGpuUnavailable = useChatStore(selectWebGpuUnavailable);
  const searchStatus = useChatStore(selectSearchStatus);
  const generationStatus = useChatStore(selectGenerationStatus);

  const setGenerating = useChatStore((s) => s.setGenerating);
  const appendStreamToken = useChatStore((s) => s.appendStreamToken);
  const setAnswer = useChatStore((s) => s.setAnswer);
  const setGenerationError = useChatStore((s) => s.setGenerationError);

  // Track which turn we've already generated for (avoid double-triggering)
  const lastGeneratedTurnId = useRef<string | null>(null);

  const latestTurn = history[0] ?? null;

  useEffect(() => {
    // Only generate when:
    // 1. Search has completed (not still searching)
    // 2. There's a latest turn we haven't generated for yet
    // 3. Generation is not already in flight
    // 4. WebGPU is available (non-WebGPU browsers skip generation)
    if (
      searchStatus !== 'idle' ||
      latestTurn === null ||
      latestTurn.id === lastGeneratedTurnId.current ||
      generationStatus === 'generating' ||
      webGpuUnavailable
    ) {
      return;
    }

    // Mark this turn as being generated
    lastGeneratedTurnId.current = latestTurn.id;

    const turnId = latestTurn.id;
    const { query, chunks } = latestTurn;

    let cancelled = false;

    setGenerating();

    void generate({
      query,
      chunks,
      onToken: (token) => {
        if (!cancelled) appendStreamToken(token);
      },
      onDone: (fullText) => {
        if (cancelled) return;

        const sourceCount = chunks.length;
        const { validIndices } = lintCitations(fullText, sourceCount);

        // Map 1-based citation indices back to chunk IDs
        const citedChunkIds = new Set(
          validIndices
            .map((idx) => chunks[idx - 1]?.id)
            .filter((id): id is string => id !== undefined),
        );

        const lowGrounding = isLowGrounding(fullText, sourceCount);

        setAnswer(turnId, fullText, citedChunkIds, lowGrounding);
      },
      onError: (err) => {
        if (!cancelled) setGenerationError(err.message);
      },
    });

    return () => { cancelled = true; };
  }, [
    searchStatus,
    latestTurn,
    generationStatus,
    webGpuUnavailable,
    setGenerating,
    appendStreamToken,
    setAnswer,
    setGenerationError,
  ]);
}

// ---------------------------------------------------------------------------
// Page component
// ---------------------------------------------------------------------------

export default function SearchPage() {
  // Wire up automatic generation after each search
  useGenerationOrchestrator();

  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      {/* ── Query + Filters ──────────────────────────────────────────────── */}
      <div className="mb-4 flex flex-col gap-3">
        <QueryBox />
        <FilterBar />
      </div>

      {/* ── Two-column layout (desktop) / stacked (mobile) ──────────────── */}
      <div className="flex flex-col gap-6 lg:flex-row lg:gap-6">
        {/*
          Left / top column: answer stream
          - flex-1 so it takes available space on desktop
          - full width on mobile
        */}
        <div className="flex-1 min-w-0">
          <AnswerStream />
        </div>

        {/*
          Right / bottom column: source sidebar
          - fixed width on desktop (w-80)
          - full width on mobile
        */}
        <div className="w-full lg:w-80 shrink-0">
          <SourceSidebar />
        </div>
      </div>
    </div>
  );
}
