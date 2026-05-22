/**
 * Search submission hook (M6.2 / M6.3).
 *
 * In M6, query embedding is not yet available in the browser (WebGPU / M7).
 * The hook calls POST /embed via the server sidecar proxy to obtain the
 * query vector, then calls POST /search.  If embedding fails, the error is
 * surfaced to the user and the search is aborted.
 */

'use client';

import { useCallback } from 'react';

import { fetchEmbed, fetchSearch, SearchApiError } from '../api';
import {
  useChatStore,
  selectFilters,
  selectSearchStatus,
} from '../../store/chat';

export interface UseSearchReturn {
  submit: (query: string) => Promise<void>;
  isSearching: boolean;
}

export function useSearch(): UseSearchReturn {
  const filters = useChatStore(selectFilters);
  const searchStatus = useChatStore(selectSearchStatus);
  const setSearching = useChatStore((s) => s.setSearching);
  const setSearchResults = useChatStore((s) => s.setSearchResults);
  const setSearchError = useChatStore((s) => s.setSearchError);
  const setQuery = useChatStore((s) => s.setQuery);

  const submit = useCallback(
    async (query: string) => {
      const trimmed = query.trim();
      if (trimmed === '' || searchStatus === 'searching') return;

      setQuery(trimmed);
      setSearching();

      try {
        // Step 1 — embed via sidecar (start timer before embed to capture full round-trip)
        const start = Date.now();
        const { vector } = await fetchEmbed(trimmed);

        // Step 2 — full retrieval pipeline
        const response = await fetchSearch(trimmed, vector, filters);
        const timingMs = Date.now() - start;

        setSearchResults(response.chunks, response.rerankUsed, timingMs);
      } catch (err) {
        if (err instanceof SearchApiError) {
          const codeMessages: Record<string, string> = {
            sidecarsLoading: 'The embedding model is still warming up. Please try again in a moment.',
            emptyIndex: 'The index is empty. Run a reindex to get started.',
            staleIndex: 'The index is outdated (model mismatch). Please reindex.',
            dimMismatch: 'Vector dimension mismatch — please reindex.',
            networkError: 'Cannot reach the search server. Is it running?',
          };
          setSearchError(codeMessages[err.code] ?? err.message ?? 'Search failed. Please try again.');
        } else {
          setSearchError('An unexpected error occurred.');
        }
      }
    },
    [filters, searchStatus, setQuery, setSearching, setSearchResults, setSearchError],
  );

  return {
    submit,
    isSearching: searchStatus === 'searching',
  };
}
