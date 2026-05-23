/**
 * Embed path selection (M7.1).
 *
 * Selects between browser-local embedding (WebGPU via Transformers.js) and
 * the server-side proxy fallback.  The selection is made once per page load
 * based on the `webGpuUnavailable` store flag set by useWebGpu.
 *
 * Both paths return a 1024-dimensional float32 vector.
 */

import { fetchEmbed } from './api';
import { getEmbedPipeline, type ModelProgressCallback } from './transformers';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface EmbedOptions {
  /** True when the useWebGpu hook has confirmed WebGPU is not available. */
  webGpuUnavailable: boolean;
  /** Optional progress handler for model download progress. */
  onProgress?: ModelProgressCallback;
}

// ---------------------------------------------------------------------------
// Browser embed (WebGPU path)
// ---------------------------------------------------------------------------

async function embedLocal(
  text: string,
  onProgress?: ModelProgressCallback,
): Promise<number[]> {
  const pipe = await getEmbedPipeline(onProgress);

  // pipeline returns a Tensor or array — normalise to number[].
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const output: any = await (pipe as any)(text, {
    pooling: 'cls',
    normalize: true,
  });

  // Transformers.js returns a Tensor with .data (Float32Array)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: number[] | Float32Array = (output as any)?.data ?? (output as any);

  return Array.from(data as Float32Array);
}

// ---------------------------------------------------------------------------
// Proxy embed (server fallback path)
// ---------------------------------------------------------------------------

async function embedProxy(text: string): Promise<number[]> {
  const { vector } = await fetchEmbed(text);
  return vector;
}

// ---------------------------------------------------------------------------
// Public embed entry point
// ---------------------------------------------------------------------------

/**
 * Embed `text` using the appropriate path.
 *
 * - WebGPU available → runs BGE-M3 locally in the browser
 * - WebGPU unavailable → proxies to the server sidecar
 *
 * Both paths resolve to a 1024-dimensional float32 vector.
 */
export async function embedText(
  text: string,
  opts: EmbedOptions,
): Promise<number[]> {
  if (opts.webGpuUnavailable) {
    return embedProxy(text);
  }
  try {
    return await embedLocal(text, opts.onProgress);
  } catch {
    return embedProxy(text);
  }
}
