/**
 * Smoke test: importing index.ts must not start a server as a side-effect.
 *
 * If the isMainModule guard were still in place (or inverted), importing
 * index.ts would call main() and bind port 7332 — which would make this test
 * hang or fail when the port is already in use.  The test verifies that after
 * import the port remains free.
 */

import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

// Import the library module.  If main() fires as a side-effect this test will
// time-out or throw EADDRINUSE when we try to bind below.
await import('./index.js');

test('importing index.ts does not bind port 7332', async () => {
  await new Promise<void>((resolve, reject) => {
    const probe = net.createServer();
    // Allow 200 ms for any async side-effect to settle before probing.
    setTimeout(() => {
      probe.listen(7332, '127.0.0.1', () => {
        probe.close(() => resolve());
      });
      probe.on('error', (err) => {
        reject(new Error(`Port 7332 was bound after index.ts import: ${err.message}`));
      });
    }, 200);
  });
  assert.ok(true, 'port 7332 was free — main() was not called on import');
});
