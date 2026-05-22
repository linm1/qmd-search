/**
 * Zustand store for search/chat session state (M6.2).
 *
 * Immutable update discipline: every reducer returns a new state object via
 * the spread operator — no field is ever mutated in place.
 */

'use client';

import { create } from 'zustand';

import type { SearchFilters, ScoredChunk } from '@qmd-search/core';

import type { CurrentJob, DistinctValues, IndexStatus, RecentFailure } from '../lib/api';

// ---------------------------------------------------------------------------
// Readiness
// ---------------------------------------------------------------------------

export type ReadinessState =
  | 'loading'   // first status fetch in flight
  | 'ready'     // sidecar warm, index has chunks
  | 'warming'   // sidecar loading (sidecarsLoading 503)
  | 'empty'     // index has zero chunks
  | 'stale'     // embed model mismatch
  | 'error';    // any other connectivity problem

// ---------------------------------------------------------------------------
// History turn
// ---------------------------------------------------------------------------

export interface HistoryTurn {
  readonly id: string;
  readonly query: string;
  readonly chunks: readonly ScoredChunk[];
  /** Placeholder for M7 generated answer text. */
  readonly answer: string | null;
  readonly timingMs: number;
}

// ---------------------------------------------------------------------------
// State shape
// ---------------------------------------------------------------------------

export interface ChatState {
  // Query input
  query: string;

  // Search lifecycle
  searchStatus: 'idle' | 'searching' | 'error';
  searchError: string | null;

  // Current result set (latest search)
  chunks: readonly ScoredChunk[];
  rerankUsed: boolean;

  // Conversation history (most recent first)
  history: readonly HistoryTurn[];

  // Active filters
  filters: SearchFilters;

  // Index / sidecar status
  readiness: ReadinessState;
  indexStatus: IndexStatus | null;
  distinctValues: DistinctValues;

  // Failed files modal visibility
  failedFilesOpen: boolean;

  // Job polling
  activeJob: CurrentJob | null;
  queuedJobCount: number;

  // No-WebGPU banner
  webGpuUnavailable: boolean;
}

// ---------------------------------------------------------------------------
// Actions shape
// ---------------------------------------------------------------------------

export interface ChatActions {
  setQuery(query: string): void;
  setFilters(filters: Partial<SearchFilters>): void;
  clearFilters(): void;

  setSearching(): void;
  setSearchResults(
    chunks: readonly ScoredChunk[],
    rerankUsed: boolean,
    timingMs: number,
  ): void;
  setSearchError(message: string): void;

  setIndexStatus(status: IndexStatus): void;
  setReadiness(readiness: ReadinessState): void;

  setFailedFilesOpen(open: boolean): void;
  setWebGpuUnavailable(unavailable: boolean): void;

  dismissHistory(id: string): void;
  clearHistory(): void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let _turnCounter = 0;
function newTurnId(): string {
  _turnCounter += 1;
  return `turn-${Date.now()}-${_turnCounter}`;
}

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

const INITIAL_DISTINCT: DistinctValues = {
  docType: [],
  study: [],
  status: [],
};

const INITIAL_STATE: ChatState = {
  query: '',
  searchStatus: 'idle',
  searchError: null,
  chunks: [],
  rerankUsed: false,
  history: [],
  filters: {},
  readiness: 'loading',
  indexStatus: null,
  distinctValues: INITIAL_DISTINCT,
  failedFilesOpen: false,
  activeJob: null,
  queuedJobCount: 0,
  webGpuUnavailable: false,
};

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useChatStore = create<ChatState & ChatActions>()((set, get) => ({
  ...INITIAL_STATE,

  setQuery(query) {
    set({ query });
  },

  setFilters(partial) {
    set((s) => ({ filters: { ...s.filters, ...partial } }));
  },

  clearFilters() {
    set({ filters: {} });
  },

  setSearching() {
    set({ searchStatus: 'searching', searchError: null });
  },

  setSearchResults(chunks, rerankUsed, timingMs) {
    const { query, history } = get();
    const turn: HistoryTurn = {
      id: newTurnId(),
      query,
      chunks,
      answer: null,
      timingMs,
    };
    set({
      searchStatus: 'idle',
      searchError: null,
      chunks,
      rerankUsed,
      history: [turn, ...history],
    });
  },

  setSearchError(message) {
    set({ searchStatus: 'error', searchError: message });
  },

  setIndexStatus(status) {
    const prevJob = get().activeJob;
    const nextJob = status.currentJob;

    // Detect job completion to trigger distinctValues refresh
    const jobJustFinished =
      prevJob !== null &&
      nextJob === null;

    set({
      indexStatus: status,
      distinctValues: status.distinctValues,
      activeJob: status.currentJob,
      // On job completion reset queued count
      queuedJobCount: jobJustFinished ? 0 : get().queuedJobCount,
    });
  },

  setReadiness(readiness) {
    set({ readiness });
  },

  setFailedFilesOpen(open) {
    set({ failedFilesOpen: open });
  },

  setWebGpuUnavailable(unavailable) {
    set({ webGpuUnavailable: unavailable });
  },

  dismissHistory(id) {
    set((s) => ({
      history: s.history.filter((t) => t.id !== id),
    }));
  },

  clearHistory() {
    set({ history: [], chunks: [], rerankUsed: false, searchStatus: 'idle', searchError: null });
  },
}));

// ---------------------------------------------------------------------------
// Selector helpers (stable references via shallow equality)
// ---------------------------------------------------------------------------

export const selectQuery = (s: ChatState) => s.query;
export const selectChunks = (s: ChatState) => s.chunks;
export const selectHistory = (s: ChatState) => s.history;
export const selectFilters = (s: ChatState) => s.filters;
export const selectSearchStatus = (s: ChatState) => s.searchStatus;
export const selectSearchError = (s: ChatState) => s.searchError;
export const selectReadiness = (s: ChatState) => s.readiness;
export const selectIndexStatus = (s: ChatState) => s.indexStatus;
export const selectDistinctValues = (s: ChatState) => s.distinctValues;
export const selectActiveJob = (s: ChatState) => s.activeJob;
export const selectFailedFilesOpen = (s: ChatState) => s.failedFilesOpen;
export const selectWebGpuUnavailable = (s: ChatState) => s.webGpuUnavailable;

// Re-export for external use
export type { RecentFailure };
