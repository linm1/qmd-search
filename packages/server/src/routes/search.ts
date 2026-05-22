/**
 * POST /search — stub handler (M5.1).
 *
 * Full implementation is completed in M5.4.  This stub exports the factory
 * function so that index.ts can register the route and M5.2–M5.4 can build
 * the body incrementally without touching the route registration.
 */

import type { Context } from 'hono';

import type { ServerConfig } from '../config.js';
import type { DatabaseHandle } from '../db/repo.js';

/**
 * Build the POST /search route handler.
 *
 * Currently returns 501 Not Implemented; will be fleshed out in M5.4.
 */
export function buildSearchHandler(
  _db: DatabaseHandle,
  _config: ServerConfig,
) {
  return (_c: Context) => {
    return new Response('Not Implemented', { status: 501 });
  };
}
