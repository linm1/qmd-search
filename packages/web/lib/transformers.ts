/**
 * Lazy Transformers.js pipeline singletons (M7.1).
 *
 * Provides two pipelines:
 *   - embedder: BGE-M3 feature-extraction pipeline (WebGPU)
 *   - generator: small instruction-tuned text-generation pipeline (WebGPU)
 *
 * Both pipelines are created exactly once per browser session.
 * The module exposes progress callbacks so the UI can show download state.
 *
 * This module is client-only: it must never be imported from server code.
 */

// Dynamically import so Next.js server-side bundling doesn't try to resolve
// the WebGPU/ONNX runtime at build time.
type TransformersModule = typeof import('@huggingface/transformers');
type Pipeline = Awaited<ReturnType<TransformersModule['pipeline']>>;

// ---------------------------------------------------------------------------
// Progress callback type (shared with UI)
// ---------------------------------------------------------------------------

export interface ModelProgress {
  /** 0–100 percentage loaded, or null while unknown */
  percent: number | null;
  /** Human-readable status text */
  status: string;
}

export type ModelProgressCallback = (progress: ModelProgress) => void;

// ---------------------------------------------------------------------------
// Model identifiers
// ---------------------------------------------------------------------------

/** BGE-M3 produces 1024-dim vectors, matching the server index. */
const EMBED_MODEL = 'Xenova/bge-m3';

/** Small Qwen2.5 instruction model — fits comfortably in GPU VRAM. */
const GEN_MODEL = 'Xenova/Qwen2.5-0.5B-Instruct';

// ---------------------------------------------------------------------------
// Singleton state
// ---------------------------------------------------------------------------

let _transformers: TransformersModule | null = null;
let _embedPipeline: Pipeline | null = null;
let _genPipeline: Pipeline | null = null;

let _embedPromise: Promise<Pipeline> | null = null;
let _genPromise: Promise<Pipeline> | null = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function getTransformers(): Promise<TransformersModule> {
  if (_transformers !== null) return _transformers;
  _transformers = await import('@huggingface/transformers');
  return _transformers;
}

function parsePercent(progress: Record<string, unknown>): number | null {
  if (typeof progress.progress === 'number') {
    return Math.round(progress.progress);
  }
  return null;
}

function parseStatus(progress: Record<string, unknown>): string {
  if (typeof progress.status === 'string') return progress.status;
  return 'loading';
}

// ---------------------------------------------------------------------------
// Embed pipeline
// ---------------------------------------------------------------------------

/**
 * Load (or return already-loaded) BGE-M3 embedding pipeline.
 *
 * Uses WebGPU when available.  The caller is expected to have verified WebGPU
 * support before calling this function (see useWebGpu hook).
 *
 * @param onProgress - called repeatedly during model download
 */
export async function getEmbedPipeline(
  onProgress?: ModelProgressCallback,
): Promise<Pipeline> {
  if (_embedPipeline !== null) return _embedPipeline;

  if (_embedPromise !== null) return _embedPromise;

  _embedPromise = (async (): Promise<Pipeline> => {
    try {
      const { pipeline, env } = await getTransformers();

      // Allow remote model fetching (default) — models are cached in OPFS.
      env.allowRemoteModels = true;
      env.useBrowserCache = true;

      const pipe = await pipeline('feature-extraction', EMBED_MODEL, {
        device: 'webgpu',
        dtype: 'fp32',
        progress_callback: (progress: Record<string, unknown>) => {
          onProgress?.({
            percent: parsePercent(progress),
            status: parseStatus(progress),
          });
        },
      });

      _embedPipeline = pipe;
      return pipe;
    } catch (err) {
      _embedPromise = null;
      throw err;
    }
  })();

  return _embedPromise;
}

// ---------------------------------------------------------------------------
// Generation pipeline
// ---------------------------------------------------------------------------

/**
 * Load (or return already-loaded) text-generation pipeline.
 *
 * @param onProgress - called repeatedly during model download
 */
export async function getGenPipeline(
  onProgress?: ModelProgressCallback,
): Promise<Pipeline> {
  if (_genPipeline !== null) return _genPipeline;

  if (_genPromise !== null) return _genPromise;

  _genPromise = (async (): Promise<Pipeline> => {
    const { pipeline, env } = await getTransformers();

    env.allowRemoteModels = true;
    env.useBrowserCache = true;

    const pipe = await pipeline('text-generation', GEN_MODEL, {
      device: 'webgpu',
      dtype: 'q4',
      progress_callback: (progress: Record<string, unknown>) => {
        onProgress?.({
          percent: parsePercent(progress),
          status: parseStatus(progress),
        });
      },
    });

    _genPipeline = pipe;
    return pipe;
  })();

  return _genPromise;
}

// ---------------------------------------------------------------------------
// Reset (for testing / hot-reload)
// ---------------------------------------------------------------------------

export function _resetPipelines(): void {
  _embedPipeline = null;
  _genPipeline = null;
  _embedPromise = null;
  _genPromise = null;
  _transformers = null;
}
