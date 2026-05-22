/**
 * POST /embed — proxy to the Python sidecar for single-text embedding (M7.1).
 *
 * The browser uses this route as a fallback when WebGPU is unavailable.
 * WebGPU-capable browsers embed locally via Transformers.js and never hit
 * this route during normal operation.
 *
 * Request body: { text: string }
 * Response:     { vector: number[] }
 *
 * Errors:
 *   400 badRequest      — missing or invalid `text` field
 *   503 sidecarsLoading — sidecar /healthz not ready
 *   502 embedFailed     — sidecar returned a non-200 response
 */

import type { Context } from 'hono';

import type { ServerConfig } from '../config.js';

interface SidecarEmbedResponse {
  vector?: number[];
  embedding?: number[];
}

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

export function buildEmbedHandler(config: ServerConfig) {
  return async (c: Context): Promise<Response> => {
    // -----------------------------------------------------------------------
    // Parse and validate request body
    // -----------------------------------------------------------------------

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'badRequest', message: 'Invalid JSON body' }, 400);
    }

    const req = body as Record<string, unknown>;

    if (typeof req.text !== 'string' || req.text.trim() === '') {
      return c.json(
        { error: 'badRequest', message: 'Missing required field: text' },
        400,
      );
    }

    const text = req.text.trim();

    // -----------------------------------------------------------------------
    // Sidecar readiness check
    // -----------------------------------------------------------------------

    try {
      const healthRes = await fetch(`${config.extractorUrl}/healthz`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!healthRes.ok) {
        return c.json({ error: 'sidecarsLoading', message: 'Embedding sidecar is not ready' }, 503);
      }
      const health = (await healthRes.json()) as { ready?: boolean };
      if (health.ready !== true) {
        return c.json({ error: 'sidecarsLoading', message: 'Embedding sidecar is not ready' }, 503);
      }
    } catch {
      return c.json({ error: 'sidecarsLoading', message: 'Cannot reach embedding sidecar' }, 503);
    }

    // -----------------------------------------------------------------------
    // Forward to sidecar /embed
    // -----------------------------------------------------------------------

    let sidecarRes: Response;
    try {
      sidecarRes = await fetch(`${config.extractorUrl}/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(config.extractTimeoutMs),
      });
    } catch {
      return c.json({ error: 'embedFailed', message: 'Embedding request timed out or failed' }, 502);
    }

    if (!sidecarRes.ok) {
      return c.json(
        { error: 'embedFailed', message: `Sidecar returned ${sidecarRes.status}` },
        502,
      );
    }

    const sidecarBody = (await sidecarRes.json()) as SidecarEmbedResponse;
    const vector = sidecarBody.vector ?? sidecarBody.embedding ?? null;

    if (!Array.isArray(vector)) {
      return c.json({ error: 'embedFailed', message: 'Sidecar response missing vector field' }, 502);
    }

    return c.json({ vector });
  };
}
