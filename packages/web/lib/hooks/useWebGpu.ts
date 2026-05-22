/**
 * Detect WebGPU availability and update the store accordingly (M6.5).
 *
 * The check runs once on mount. If the navigator.gpu API is absent or the
 * adapter request fails, the store flag is set so the UI can show the banner.
 */

'use client';

import { useEffect } from 'react';

import { useChatStore } from '../../store/chat';

export function useWebGpu(): void {
  const setWebGpuUnavailable = useChatStore((s) => s.setWebGpuUnavailable);

  useEffect(() => {
    let cancelled = false;

    const check = async (): Promise<void> => {
      // navigator.gpu may not exist in older browsers or non-secure origins
      if (!('gpu' in navigator)) {
        if (!cancelled) setWebGpuUnavailable(true);
        return;
      }

      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const adapter = await (navigator as any).gpu.requestAdapter();
        if (!cancelled) {
          setWebGpuUnavailable(adapter === null);
        }
      } catch {
        if (!cancelled) setWebGpuUnavailable(true);
      }
    };

    void check();
    return () => {
      cancelled = true;
    };
  }, [setWebGpuUnavailable]);
}
