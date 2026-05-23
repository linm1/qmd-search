#!/usr/bin/env node
/**
 * dev.mjs — Path C orchestrator
 *
 * Spawns server, web, and extractor directly without cmd.exe wrappers.
 * Concurrently on Windows always wraps via `cmd.exe /s /c`, which causes
 * tsx's dynamic import (await import('./index.js')) to hang indefinitely
 * in the nested shell chain. This script uses spawn({ shell: false }) to
 * avoid the extra cmd.exe layer.
 *
 * On Windows, .CMD shims themselves require cmd.exe. We bypass them by
 * invoking `node` (the tsx/next entry points) and `uv.exe` directly.
 */

import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';

// Resolve tsx CLI — the actual .mjs entry, not the .CMD shim
const tsxCli = resolve(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');

// Resolve next binary — find via pnpm store
function findNext() {
  const pnpmStore = resolve(root, 'node_modules', '.pnpm');
  const dirs = readdirSync(pnpmStore).filter((d) => d.startsWith('next@'));
  if (dirs.length === 0) throw new Error('next not found in pnpm store');
  // Prefer the first match (stable sort by dir name)
  dirs.sort();
  return resolve(pnpmStore, dirs[0], 'node_modules', 'next', 'dist', 'bin', 'next');
}
const nextBin = findNext();

// Resolve uv — use PATH on both platforms
const uvBin = isWin ? 'uv.exe' : 'uv';

/** @type {Array<{name: string, file: string, args: string[], color: string}>} */
const procs = [
  {
    name: 'server',
    // Invoke node directly with tsx CLI — no .CMD shim, no shell
    file: process.execPath,
    args: [tsxCli, 'watch', 'packages/server/src/serve.ts'],
    color: '\x1b[36m', // cyan
  },
  {
    name: 'web',
    // Invoke node directly with next binary — no shell
    file: process.execPath,
    args: [nextBin, 'dev', 'packages/web', '--port', '3000'],
    color: '\x1b[32m', // green
  },
  {
    name: 'extractor',
    // uv is a native binary — safe to spawn without shell
    file: uvBin,
    args: [
      'run', '--project', 'packages/extractor',
      'uvicorn', 'extractor.main:app',
      '--host', '127.0.0.1', '--port', '7333',
      '--app-dir', 'packages/extractor/src',
    ],
    color: '\x1b[35m', // magenta
  },
];

const reset = '\x1b[0m';
const maxNameLen = Math.max(...procs.map((p) => p.name.length));

function prefix(name, color) {
  return `${color}[${name.padEnd(maxNameLen)}]${reset} `;
}

const children = [];

for (const proc of procs) {
  const child = spawn(proc.file, proc.args, {
    cwd: root,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
    windowsHide: false,
  });

  children.push(child);
  const pfx = prefix(proc.name, proc.color);

  child.stdout.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n')) {
      if (line.trim()) process.stdout.write(pfx + line + '\n');
    }
  });
  child.stderr.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n')) {
      if (line.trim()) process.stderr.write(pfx + line + '\n');
    }
  });
  child.on('exit', (code, signal) => {
    process.stderr.write(
      `${pfx}exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})\n`,
    );
  });
}

function cleanup(signal) {
  process.stderr.write(`\nReceived ${signal}, killing children...\n`);
  for (const child of children) {
    if (!child.killed) child.kill(signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM');
  }
  process.exit(0);
}

process.on('SIGINT', () => cleanup('SIGINT'));
process.on('SIGTERM', () => cleanup('SIGTERM'));
