/**
 * Source list panel (M6.3).
 *
 * Displays the current chunk results as numbered source items.
 * Each item shows:
 *   - Rank number
 *   - File path (truncated)
 *   - Heading breadcrumb
 *   - Score + timing breakdown (collapsed by default)
 *   - Cited state (populated after generation completes)
 *   - Open-file button
 *
 * Uses a minimal POST /open wrapper; gracefully degrades if the route is
 * not yet implemented on the server.
 */

'use client';

import { useState } from 'react';

import type { ScoredChunk } from '@qmd-search/core';

import { postOpenFile, SearchApiError } from '../lib/api';
import { useChatStore, selectChunks, selectSearchStatus, selectHistory, selectGenerationStatus } from '../store/chat';

// ---------------------------------------------------------------------------
// Sub-component: single source card
// ---------------------------------------------------------------------------

interface SourceCardProps {
  rank: number;
  chunk: ScoredChunk;
  cited: boolean | null;
}

function SourceCard({ rank, chunk, cited }: SourceCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const heading =
    chunk.headingPath.length > 0
      ? chunk.headingPath.join(' › ')
      : '(no heading)';

  const shortPath = chunk.filePath.replace(/\\/g, '/').split('/').slice(-3).join('/');

  const handleOpen = async () => {
    setOpening(true);
    setOpenError(null);
    try {
      await postOpenFile(chunk.filePath);
    } catch (err) {
      if (err instanceof SearchApiError && err.status === 404) {
        setOpenError('Open not available on this server version.');
      } else {
        setOpenError('Could not open file.');
      }
    } finally {
      setOpening(false);
    }
  };

  return (
    <article
      className="flex flex-col gap-1 rounded-lg border border-(--color-border) bg-white p-3 shadow-sm"
      aria-label={`Source ${rank}: ${shortPath}`}
    >
      {/* Header row */}
      <div className="flex items-start gap-2">
        {/* Rank badge */}
        <span
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded bg-(--color-surface-alt) text-xs font-semibold text-(--color-text-muted)"
          aria-label={`Rank ${rank}`}
        >
          {rank}
        </span>

        {/* Path + heading */}
        <div className="min-w-0 flex-1">
          <p
            className="truncate text-xs font-medium text-(--color-text)"
            title={chunk.filePath}
          >
            {shortPath}
          </p>
          <p className="truncate text-xs text-(--color-text-muted)">{heading}</p>
        </div>

        {/* Cited state (null = generation not done yet) */}
        {cited === true && (
          <span className="shrink-0 rounded-full bg-(--color-accent)/10 px-1.5 py-0.5 text-[10px] font-medium text-(--color-accent)">
            cited
          </span>
        )}
        {cited === false && (
          <span className="shrink-0 rounded-full bg-(--color-surface-alt) px-1.5 py-0.5 text-[10px] font-medium text-(--color-text-muted)">
            uncited
          </span>
        )}

        {/* Open button */}
        <button
          type="button"
          onClick={() => void handleOpen()}
          disabled={opening}
          title={`Open ${chunk.filePath} in editor`}
          className="shrink-0 rounded p-1 text-(--color-text-muted) hover:text-(--color-accent) hover:bg-(--color-accent)/10 disabled:opacity-40 transition-colors"
          aria-label={`Open file ${shortPath}`}
        >
          {opening ? (
            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border border-current border-t-transparent" />
          ) : (
            <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
              <path
                d="M6 2H3a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9m-5-1 5-5m0 0H9m5 0v5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>
      </div>

      {/* Excerpt */}
      <p className="line-clamp-2 text-xs text-(--color-text-muted) leading-relaxed">
        {chunk.text}
      </p>

      {/* Score toggle */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="self-start text-[10px] text-(--color-text-muted) hover:text-(--color-text) transition-colors"
        aria-expanded={expanded}
      >
        {expanded ? '▲ less' : '▼ score detail'}
      </button>

      {expanded && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[10px] text-(--color-text-muted)">
          <dt>RRF score</dt>
          <dd className="font-mono">{chunk.scoreBreakdown.rrfScore.toFixed(4)}</dd>
          {chunk.scoreBreakdown.bm25Rank !== undefined && (
            <>
              <dt>BM25 rank</dt>
              <dd className="font-mono">{chunk.scoreBreakdown.bm25Rank}</dd>
            </>
          )}
          {chunk.scoreBreakdown.denseRank !== undefined && (
            <>
              <dt>Dense rank</dt>
              <dd className="font-mono">{chunk.scoreBreakdown.denseRank}</dd>
            </>
          )}
          {chunk.scoreBreakdown.rerankScore !== undefined && (
            <>
              <dt>Rerank</dt>
              <dd className="font-mono">{chunk.scoreBreakdown.rerankScore.toFixed(4)}</dd>
            </>
          )}
          <dt>Recency adj</dt>
          <dd className="font-mono">{chunk.scoreBreakdown.recencyAdj.toFixed(3)}</dd>
          {chunk.type === 'code' && chunk.lang && (
            <>
              <dt>Lang</dt>
              <dd className="font-mono">{chunk.lang}</dd>
            </>
          )}
        </dl>
      )}

      {openError !== null && (
        <p className="text-[10px] text-(--color-danger)">{openError}</p>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// SourceSidebar
// ---------------------------------------------------------------------------

export function SourceSidebar() {
  const chunks = useChatStore(selectChunks);
  const searchStatus = useChatStore(selectSearchStatus);
  const history = useChatStore(selectHistory);
  const generationStatus = useChatStore(selectGenerationStatus);

  // Derive cited set from latest history turn once generation is done
  const latestTurn = history[0] ?? null;
  const citedChunkIds =
    generationStatus === 'done' && latestTurn !== null
      ? latestTurn.citedChunkIds
      : null;

  if (searchStatus === 'searching') {
    return (
      <aside
        className="flex flex-col gap-2"
        aria-label="Sources"
        aria-busy="true"
      >
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            key={i}
            className="h-20 animate-pulse rounded-lg bg-(--color-surface-alt)"
          />
        ))}
      </aside>
    );
  }

  if (chunks.length === 0) {
    return (
      <aside className="flex flex-col items-center justify-center gap-2 py-12 text-(--color-text-muted)" aria-label="Sources">
        <svg viewBox="0 0 24 24" fill="none" className="h-8 w-8 opacity-40" aria-hidden="true">
          <path
            d="M21 21l-4.35-4.35m0 0A7.5 7.5 0 1 0 4.65 4.65a7.5 7.5 0 0 0 11.9 11.9Z"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
        <p className="text-sm">No sources yet</p>
        <p className="text-xs text-center max-w-40">Enter a query above to retrieve matching document sections.</p>
      </aside>
    );
  }

  return (
    <aside className="flex flex-col gap-2" aria-label={`${chunks.length} sources`}>
      <p className="text-xs font-medium text-(--color-text-muted) mb-1">
        {chunks.length} source{chunks.length !== 1 ? 's' : ''}
      </p>
      {chunks.map((chunk, i) => {
        // cited: true if cited, false if generation done but uncited, null if not yet determined
        const cited =
          citedChunkIds !== null ? citedChunkIds.has(chunk.id) : null;
        return <SourceCard key={chunk.id} rank={i + 1} chunk={chunk} cited={cited} />;
      })}
    </aside>
  );
}
