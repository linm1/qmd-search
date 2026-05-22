/**
 * Polls GET /index/status and keeps the store in sync (M6.2).
 *
 * Strategy: poll every POLL_INTERVAL_MS when a job is active, and every
 * IDLE_INTERVAL_MS otherwise.  This avoids heavy continuous polling while
 * still reacting quickly to job completion.
 */

'use client';

import { useEffect, useRef, useCallback } from 'react';

import { fetchIndexStatus, SearchApiError } from '../api';
import {
  useChatStore,
  type ReadinessState,
} from '../../store/chat';

const POLL_INTERVAL_MS = 2_000;
const IDLE_INTERVAL_MS = 30_000;

function deriveReadiness(
  status: Awaited<ReturnType<typeof fetchIndexStatus>>,
): ReadinessState {
  if (status.staleIndex) return 'stale';
  if (status.totalChunks === 0) return 'empty';
  return 'ready';
}

export function useIndexStatus(): void {
  const setIndexStatus = useChatStore((s) => s.setIndexStatus);
  const setReadiness = useChatStore((s) => s.setReadiness);
  const activeJob = useChatStore((s) => s.activeJob);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const poll = useCallback(async () => {
    try {
      const status = await fetchIndexStatus();
      if (!mountedRef.current) return;
      setIndexStatus(status);
      setReadiness(deriveReadiness(status));
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof SearchApiError) {
        if (err.code === 'sidecarsLoading') {
          setReadiness('warming');
        } else if (err.status === 0) {
          setReadiness('error');
        } else {
          setReadiness('error');
        }
      } else {
        setReadiness('error');
      }
    }
  }, [setIndexStatus, setReadiness]);

  useEffect(() => {
    mountedRef.current = true;

    const schedule = (): void => {
      if (!mountedRef.current) return;
      const delay = activeJob !== null ? POLL_INTERVAL_MS : IDLE_INTERVAL_MS;
      timerRef.current = setTimeout(async () => {
        await poll();
        schedule();
      }, delay);
    };

    // Initial fetch immediately, then schedule recurring
    void poll().then(() => schedule());

    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [poll, activeJob]);
}
