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

export type GenerationStatus = 'idle' | 'generating' | 'done' | 'error';

export interface HistoryTurn {
  readonly id: string;
  readonly query: string;
  readonly chunks: readonly ScoredChunk[];
  /** Streaming / completed answer text. */
  readonly answer: string | null;
  readonly timingMs: number;
  /** IDs of chunks that were cited in the generated answer. */
  readonly citedChunkIds: ReadonlySet<string>;
  /** Whether the answer has a low grounding ratio. */
  readonly lowGrounding: boolean;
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

  // No-WebGPU banner
  webGpuUnavailable: boolean;

  // Generation state (M7)
  generationStatus: GenerationStatus;
  generationError: string | null;
  /** Accumulated streamed answer text for the in-flight turn. */
  streamingAnswer: string;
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

  // M7 generation actions
  setGenerating(): void;
  appendStreamToken(token: string): void;
  setAnswer(
    turnId: string,
    answer: string,
    citedChunkIds: ReadonlySet<string>,
    lowGrounding: boolean,
  ): void;
  setGenerationError(message: string): void;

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
  webGpuUnavailable: false,
  generationStatus: 'idle',
  generationError: null,
  streamingAnswer: '',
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
      citedChunkIds: new Set(),
      lowGrounding: false,
    };
    set({
      searchStatus: 'idle',
      searchError: null,
      chunks,
      rerankUsed,
      history: [turn, ...history],
      // Reset generation state for fresh turn
      generationStatus: 'idle',
      generationError: null,
      streamingAnswer: '',
    });
  },

  setSearchError(message) {
    set({ searchStatus: 'error', searchError: message });
  },

  setIndexStatus(status) {
    set({
      indexStatus: status,
      distinctValues: status.distinctValues,
      activeJob: status.currentJob,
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

  setGenerating() {
    set({ generationStatus: 'generating', generationError: null, streamingAnswer: '' });
  },

  appendStreamToken(token) {
    set((s) => ({ streamingAnswer: s.streamingAnswer + token }));
  },

  setAnswer(turnId, answer, citedChunkIds, lowGrounding) {
    set((s) => ({
      generationStatus: 'done',
      streamingAnswer: '',
      history: s.history.map((t) =>
        t.id === turnId
          ? { ...t, answer, citedChunkIds, lowGrounding }
          : t,
      ),
    }));
  },

  setGenerationError(message) {
    set({ generationStatus: 'error', generationError: message });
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
export const selectGenerationStatus = (s: ChatState) => s.generationStatus;
export const selectGenerationError = (s: ChatState) => s.generationError;
export const selectStreamingAnswer = (s: ChatState) => s.streamingAnswer;

// Re-export for external use
export type { RecentFailure };
