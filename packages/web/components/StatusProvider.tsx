/**
 * Client component that runs global side-effect hooks (M6.2 / M6.5).
 *
 * Mounted once in the root layout to start status polling and WebGPU
 * detection. All state is written into the Zustand store — no prop drilling.
 */

'use client';

import { useIndexStatus } from '../lib/hooks/useIndexStatus';
import { useWebGpu } from '../lib/hooks/useWebGpu';

interface StatusProviderProps {
  children: React.ReactNode;
}

export function StatusProvider({ children }: StatusProviderProps) {
  useIndexStatus();
  useWebGpu();

  // This component renders no DOM — just runs the hooks
  return <>{children}</>;
}
