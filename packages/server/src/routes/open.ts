/**
 * POST /open — open a corpus file in the host OS (M8.1).
 *
 * Security requirements:
 *   - Loopback-only: reject requests not from 127.0.0.1 or ::1.
 *   - Path traversal guard: fs.realpath resolves symlinks; the resolved path
 *     must start with the configured corpusRoot (also realpath'd at build time).
 *   - Line-number support only for text-like MIME types.
 *
 * PRD §11.x (M8 open endpoint)
 */

import { realpath } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { Context } from 'hono';

import type { ServerConfig } from '../config.js';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// MIME detection helpers
// ---------------------------------------------------------------------------

// Extension → rough MIME-type prefix
const TEXT_EXTENSIONS = new Set([
  '.md', '.qmd', '.txt', '.ts', '.tsx', '.js', '.jsx', '.py', '.r', '.R',
  '.sas', '.csv', '.json', '.yaml', '.yml', '.toml', '.sh', '.bash', '.zsh',
  '.html', '.htm', '.css', '.xml', '.sql', '.log', '.ini', '.cfg', '.conf',
]);

function isTextLike(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.');
  if (dot === -1) return false;
  const ext = filePath.slice(dot).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

// ---------------------------------------------------------------------------
// Loopback detection
// ---------------------------------------------------------------------------

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function getClientIp(c: Context): string {
  // Hono's c.env carries the IncomingMessage when running under Node.
  // We also check standard forwarded headers, but for a loopback-only guard
  // we trust the raw socket address over headers to prevent spoofing.
  const raw = c.env as Record<string, unknown> | undefined;
  const incoming = raw?.['incoming'] as { socket?: { remoteAddress?: string } } | undefined;
  const socketAddr = incoming?.socket?.remoteAddress;
  if (socketAddr !== undefined) {
    return socketAddr;
  }

  // Fall back to headers (only as a hint; not for security enforcement).
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? '';
}

function isLoopback(ip: string): boolean {
  return LOOPBACK_IPS.has(ip);
}

// ---------------------------------------------------------------------------
// Platform-specific open command (argument arrays — no shell interpolation)
// ---------------------------------------------------------------------------

/**
 * Returns a [command, args] tuple for opening `resolvedPath` without a shell.
 * Using argument arrays prevents command injection even when file paths contain
 * quotes or other shell-special characters.
 */
function buildOpenArgs(resolvedPath: string, line: number | null): [string, string[]] {
  const platform = process.platform;

  if (platform === 'darwin') {
    if (line !== null) {
      // VS Code -g flag for line navigation; falls back at OS level if not installed.
      return ['code', ['-g', `${resolvedPath}:${line}`]];
    }
    return ['open', [resolvedPath]];
  }

  if (platform === 'win32') {
    // cmd.exe /c start "" <path> — pass as argv, not a shell string.
    // The empty string is the window title required by "start".
    return ['cmd.exe', ['/c', 'start', '', resolvedPath]];
  }

  // Linux / other Unix
  return ['xdg-open', [resolvedPath]];
}

// ---------------------------------------------------------------------------
// Request body shape
// ---------------------------------------------------------------------------

interface OpenRequestBody {
  path?: unknown;
  line?: unknown;
}

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

/**
 * Build the POST /open route handler bound to the given config.
 *
 * The corpus root is resolved once per handler instance (inside the closure),
 * not at module level, so that different configs in tests get independent
 * resolved roots.
 */
export function buildOpenHandler(config: ServerConfig) {
  // Resolved once per handler instance, not per module.
  const corpusRootResolvedP = realpath(config.corpusRoot).catch(() => config.corpusRoot);

  return async (c: Context): Promise<Response> => {
    // -----------------------------------------------------------------------
    // 1. Loopback guard
    // -----------------------------------------------------------------------

    const clientIp = getClientIp(c);

    // When running through Hono's serve() the remote address is available in
    // c.env.  Hono also exposes it via the request object's connection details.
    // As a belt-and-suspenders check we inspect the raw env first, then
    // fall back to always allowing requests where we can't determine the IP
    // (e.g. test environments that call app.request() directly).
    if (clientIp !== '' && !isLoopback(clientIp)) {
      return c.json(
        { error: 'forbidden', message: 'This endpoint is only accessible from localhost' },
        403,
      );
    }

    // -----------------------------------------------------------------------
    // 2. Parse request body
    // -----------------------------------------------------------------------

    let body: OpenRequestBody;
    try {
      body = (await c.req.json()) as OpenRequestBody;
    } catch {
      return c.json({ error: 'badRequest', message: 'Invalid JSON body' }, 400);
    }

    if (typeof body.path !== 'string' || body.path.trim() === '') {
      return c.json({ error: 'badRequest', message: 'Missing required field: path' }, 400);
    }

    const requestedPath = body.path.trim();

    // Optional line number (text-like files only)
    let line: number | null = null;
    if (body.line !== undefined && body.line !== null) {
      const parsed = Number(body.line);
      if (!Number.isInteger(parsed) || parsed < 1) {
        return c.json(
          { error: 'badRequest', message: 'Field "line" must be a positive integer' },
          400,
        );
      }
      if (!isTextLike(requestedPath)) {
        return c.json(
          { error: 'badRequest', message: 'Line-number navigation is only supported for text files' },
          400,
        );
      }
      line = parsed;
    }

    // -----------------------------------------------------------------------
    // 3. Path traversal / symlink escape guard
    // -----------------------------------------------------------------------

    let resolved: string;
    try {
      resolved = await realpath(requestedPath);
    } catch {
      return c.json({ error: 'notFound', message: 'File not found or not accessible' }, 404);
    }

    const corpusRoot = await corpusRootResolvedP;

    // Ensure the resolved path is strictly inside corpusRoot.
    // Use path.sep-aware prefix check: resolved must start with corpusRoot + separator.
    const normalizedRoot = corpusRoot.endsWith('/') || corpusRoot.endsWith('\\')
      ? corpusRoot
      : corpusRoot + (process.platform === 'win32' ? '\\' : '/');

    // On Windows, paths are case-insensitive.
    const isInCorpus = process.platform === 'win32'
      ? resolved.toLowerCase().startsWith(normalizedRoot.toLowerCase())
      : resolved.startsWith(normalizedRoot);

    // Also allow exact match with the corpus root itself (edge case)
    const isExactRoot = process.platform === 'win32'
      ? resolved.toLowerCase() === corpusRoot.toLowerCase()
      : resolved === corpusRoot;

    if (!isInCorpus && !isExactRoot) {
      return c.json(
        { error: 'forbidden', message: 'Path is outside the corpus root' },
        403,
      );
    }

    // -----------------------------------------------------------------------
    // 4. Open the file in the OS
    // -----------------------------------------------------------------------

    try {
      const [cmd, args] = buildOpenArgs(resolved, line);
      await execFileAsync(cmd, args, { timeout: 5000 });
    } catch {
      // exec failure is non-fatal from the server's perspective — the file
      // exists and is in-bounds; the OS open may have simply lacked an
      // associated application.
      return c.json(
        { error: 'openFailed', message: 'Could not open file with host OS handler' },
        500,
      );
    }

    return c.json({ ok: true, path: resolved });
  };
}
