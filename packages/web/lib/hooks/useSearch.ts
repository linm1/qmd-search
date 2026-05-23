/**
 * Search submission hook (M7.1 / M6.2 / M6.3).
 *
 * Routes query embedding through `embedText()` which selects between
 * browser-local BGE-M3 (WebGPU) and the server sidecar proxy depending on
 * the `webGpuUnavailable` store flag set by useWebGpu.  The resulting vector
 * is passed to POST /search.  If embedding fails, the error is surfaced to
 * the user and the search is aborted.
 */

'use client';

import { useCallback } from 'react';

import { fetchSearch, SearchApiError } from '../api';
import { embedText } from '../embed';
import {
  useChatStore,
  selectFilters,
  selectSearchStatus,
  selectWebGpuUnavailable,
} from '../../store/chat';

export interface UseSearchReturn {
  submit: (query: string) => Promise<void>;
  isSearching: boolean;
}

export function useSearch(): UseSearchReturn {
  const filters = useChatStore(selectFilters);
  const searchStatus = useChatStore(selectSearchStatus);
  const webGpuUnavailable = useChatStore(selectWebGpuUnavailable);
  const setSearching = useChatStore((s) => s.setSearching);
  const setSearchResults = useChatStore((s) => s.setSearchResults);
  const setSearchError = useChatStore((s) => s.setSearchError);
  const setQuery = useChatStore((s) => s.setQuery);
  const setReadiness = useChatStore((s) => s.setReadiness);

  const submit = useCallback(
    async (query: string) => {
      const trimmed = query.trim();
      if (trimmed === '' || searchStatus === 'searching') return;

      setQuery(trimmed);
      setSearching();

      try {
        // Step 1 — embed via WebGPU (local BGE-M3) or server sidecar proxy.
        // embedText() routes based on webGpuUnavailable set by useWebGpu.
        const start = Date.now();
        const vector = await embedText(trimmed, {
          webGpuUnavailable,
          onProgress: () => { setReadiness('warming'); },
        });

        // Step 2 — full retrieval pipeline
        const response = await fetchSearch(trimmed, vector, filters);
        const timingMs = Date.now() - start;

        setSearchResults(response.chunks, response.rerankUsed, timingMs);
      } catch (err) {
        if (err instanceof SearchApiError) {
          const codeMessages: Record<string, string> = {
            sidecarsLoading: 'The embedding model is still warming up. Please try again in a moment.',
            sidecarDown: 'Search service unavailable — please restart the server.',
            emptyIndex: 'The index is empty. Run a reindex to get started.',
            staleIndex: 'The index is outdated (model mismatch). Please reindex.',
            dimMismatch: 'Vector dimension mismatch — please reindex.',
            networkError: 'Cannot reach the search server. Is it running?',
          };
          setSearchError(codeMessages[err.code] ?? err.message ?? 'Search failed. Please try again.');
        } else {
          setSearchError('Search failed. Please try again.');
        }
      }
    },
    [filters, searchStatus, webGpuUnavailable, setQuery, setSearching, setSearchResults, setSearchError, setReadiness],
  );

  return {
    submit,
    isSearching: searchStatus === 'searching',
  };
}
