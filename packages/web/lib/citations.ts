/**
 * Citation parsing and grounding lint (M7.4).
 *
 * Provides:
 *   1. CitationStateMachine — handles `[`, digits, and `]` arriving in
 *      separate stream callbacks (split-chunk citation recovery).
 *   2. lintCitations — post-stream pass that converts out-of-range citation
 *      markers to struck-through spans and collects cited chunk IDs.
 *   3. calcGroundingRatio — sentence-level grounded-sentence ratio.
 *
 * Citation markers: [1] through [N] where N is the number of source chunks.
 *   - [0] is invalid (1-based)
 *   - [N+1] and above are invalid
 *   - [a] is a false start (non-digit after `[`) — ignored
 *   - Multi-digit: [12] handled naturally by the digit accumulator
 */

// ---------------------------------------------------------------------------
// 1. Citation state machine (streaming)
// ---------------------------------------------------------------------------

type MachineState = 'TEXT' | 'OPEN' | 'DIGITS' | 'CLOSE';

export interface CitationMachineResult {
  /** Display text with citation markers as `[N]` strings. */
  text: string;
  /** 1-based citation indices found so far. */
  foundIndices: number[];
}

/**
 * Streaming state machine that handles citation markers split across chunks.
 *
 * Call `push(token)` for each incoming token.
 * Call `flush()` when streaming ends to get any remaining buffered content.
 */
export class CitationStateMachine {
  private _state: MachineState = 'TEXT';
  /** Buffer for the current partial citation candidate, including `[`. */
  private _buf: string = '';
  /** Accumulated output text. */
  private _output: string = '';
  /** Found citation indices (1-based). */
  private _found: number[] = [];

  push(token: string): string {
    let emitted = '';
    for (const ch of token) {
      emitted += this._processChar(ch);
    }
    return emitted;
  }

  private _processChar(ch: string): string {
    switch (this._state) {
      case 'TEXT': {
        if (ch === '[') {
          this._state = 'OPEN';
          this._buf = '[';
          return '';
        }
        this._output += ch;
        return ch;
      }

      case 'OPEN': {
        if (ch >= '0' && ch <= '9') {
          this._state = 'DIGITS';
          this._buf += ch;
          return '';
        }
        // False start — not a citation marker (e.g., `[a]`, `[[`, `[]`)
        const flushed = this._buf + ch;
        this._state = 'TEXT';
        this._buf = '';
        this._output += flushed;
        return flushed;
      }

      case 'DIGITS': {
        if (ch >= '0' && ch <= '9') {
          this._buf += ch;
          return '';
        }
        if (ch === ']') {
          // Complete citation found
          this._state = 'CLOSE';
          const numStr = this._buf.slice(1); // strip leading `[`
          const num = parseInt(numStr, 10);
          const marker = `[${num}]`;
          if (!this._found.includes(num)) {
            this._found.push(num);
          }
          this._buf = '';
          this._output += marker;
          this._state = 'TEXT';
          return marker;
        }
        // Not a digit or `]` — was a false start with digits (e.g., `[1a]`)
        const flushed = this._buf + ch;
        this._state = 'TEXT';
        this._buf = '';
        this._output += flushed;
        return flushed;
      }

      case 'CLOSE': {
        // Should not normally reach here — reset to TEXT
        this._state = 'TEXT';
        return this._processChar(ch);
      }
    }
  }

  /**
   * Flush any remaining buffered content at end of stream.
   * Returns text to append.
   */
  flush(): string {
    if (this._buf !== '') {
      const flushed = this._buf;
      this._output += flushed;
      this._buf = '';
      this._state = 'TEXT';
      return flushed;
    }
    return '';
  }

  get output(): string {
    return this._output;
  }

  get foundIndices(): readonly number[] {
    return this._found;
  }
}

// ---------------------------------------------------------------------------
// 2. Post-stream citation lint
// ---------------------------------------------------------------------------

/**
 * A segment of the linted answer text.
 *
 * - kind 'text'    → plain text
 * - kind 'cite'    → valid citation [N]
 * - kind 'invalid' → out-of-range citation — should be struck through in UI
 */
export type LintSegment =
  | { kind: 'text'; value: string }
  | { kind: 'cite'; index: number; value: string }
  | { kind: 'invalid'; index: number; value: string };

export interface LintResult {
  segments: LintSegment[];
  /** 1-based indices of valid citations actually present. */
  validIndices: number[];
  /** 1-based indices that were struck through (out of range). */
  invalidIndices: number[];
}

/**
 * Parse `answerText` and classify each `[N]` marker as valid or invalid.
 *
 * @param answerText  The completed answer string.
 * @param sourceCount Number of available sources (valid range is 1..sourceCount).
 */
export function lintCitations(answerText: string, sourceCount: number): LintResult {
  const segments: LintSegment[] = [];
  const validIndices: number[] = [];
  const invalidIndices: number[] = [];

  // Match [N] markers where N is one or more digits
  const MARKER_RE = /\[(\d+)\]/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = MARKER_RE.exec(answerText)) !== null) {
    // Text before this marker
    if (match.index > lastIndex) {
      segments.push({ kind: 'text', value: answerText.slice(lastIndex, match.index) });
    }

    const num = parseInt(match[1] ?? '0', 10);
    const isValid = num >= 1 && num <= sourceCount;

    if (isValid) {
      if (!validIndices.includes(num)) validIndices.push(num);
      segments.push({ kind: 'cite', index: num, value: match[0] });
    } else {
      if (!invalidIndices.includes(num)) invalidIndices.push(num);
      segments.push({ kind: 'invalid', index: num, value: match[0] });
    }

    lastIndex = match.index + match[0].length;
  }

  // Remaining text after last marker
  if (lastIndex < answerText.length) {
    segments.push({ kind: 'text', value: answerText.slice(lastIndex) });
  }

  return { segments, validIndices, invalidIndices };
}

// ---------------------------------------------------------------------------
// 3. Grounding ratio
// ---------------------------------------------------------------------------

/**
 * Split `text` into sentences on `.`, `!`, `?`.
 * Empty strings after split are filtered out.
 */
function splitSentences(text: string): string[] {
  return text
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Calculate the ratio of sentences that contain at least one valid citation.
 *
 * Returns a value in [0, 1].  Returns 1 when there are no sentences
 * (vacuously grounded).
 *
 * @param answerText   The completed answer text.
 * @param sourceCount  Number of available source chunks.
 */
export function calcGroundingRatio(
  answerText: string,
  sourceCount: number,
): number {
  const sentences = splitSentences(answerText);
  if (sentences.length === 0) return 1;

  const MARKER_RE = /\[(\d+)\]/g;

  let groundedCount = 0;
  for (const sentence of sentences) {
    MARKER_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    let grounded = false;
    while ((match = MARKER_RE.exec(sentence)) !== null) {
      const num = parseInt(match[1] ?? '0', 10);
      if (num >= 1 && num <= sourceCount) {
        grounded = true;
        break;
      }
    }
    if (grounded) groundedCount += 1;
  }

  return groundedCount / sentences.length;
}

/**
 * Threshold below which an answer is considered "low grounding".
 * At least 50% of sentences must cite a valid source.
 */
export const LOW_GROUNDING_THRESHOLD = 0.5;

/**
 * Return true if the answer has a low grounding ratio.
 */
export function isLowGrounding(answerText: string, sourceCount: number): boolean {
  return calcGroundingRatio(answerText, sourceCount) < LOW_GROUNDING_THRESHOLD;
}
