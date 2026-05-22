/**
 * Unit tests for citation parsing state machine and grounding lint (M7.4).
 */

import { describe, it, expect, beforeEach } from 'vitest';

import {
  CitationStateMachine,
  lintCitations,
  calcGroundingRatio,
  isLowGrounding,
  LOW_GROUNDING_THRESHOLD,
} from './citations';

// ---------------------------------------------------------------------------
// CitationStateMachine
// ---------------------------------------------------------------------------

describe('CitationStateMachine — basic single-chunk tokens', () => {
  let sm: CitationStateMachine;

  beforeEach(() => {
    sm = new CitationStateMachine();
  });

  it('passes plain text through unchanged', () => {
    const emitted = sm.push('Hello world');
    expect(emitted).toBe('Hello world');
    expect(sm.output).toBe('Hello world');
  });

  it('detects a complete citation in one token', () => {
    sm.push('Some text [1] here');
    expect(sm.output).toBe('Some text [1] here');
    expect(sm.foundIndices).toEqual([1]);
  });

  it('detects multi-digit citation [12]', () => {
    sm.push('Result [12] found');
    expect(sm.output).toContain('[12]');
    expect(sm.foundIndices).toContain(12);
  });

  it('ignores false start [a]', () => {
    sm.push('[a]');
    expect(sm.output).toBe('[a]');
    expect(sm.foundIndices).toHaveLength(0);
  });

  it('handles multiple citations in one token', () => {
    sm.push('First [1] and second [2].');
    expect(sm.output).toBe('First [1] and second [2].');
    expect(sm.foundIndices).toEqual([1, 2]);
  });

  it('does not duplicate citation index when seen twice', () => {
    sm.push('[1] text [1] again');
    expect(sm.foundIndices).toEqual([1]);
  });
});

describe('CitationStateMachine — split across multiple push calls', () => {
  let sm: CitationStateMachine;

  beforeEach(() => {
    sm = new CitationStateMachine();
  });

  it('handles [ and 1 arriving in separate calls', () => {
    sm.push('[');
    sm.push('1');
    sm.push(']');
    expect(sm.output).toBe('[1]');
    expect(sm.foundIndices).toEqual([1]);
  });

  it('handles [ arriving alone, then digit + ]', () => {
    sm.push('text [');
    sm.push('3]');
    expect(sm.output).toBe('text [3]');
    expect(sm.foundIndices).toEqual([3]);
  });

  it('handles multi-digit split across chunks', () => {
    sm.push('see [');
    sm.push('1');
    sm.push('2');
    sm.push(']');
    expect(sm.output).toBe('see [12]');
    expect(sm.foundIndices).toContain(12);
  });

  it('recovers false start when [ is followed by non-digit in next push', () => {
    sm.push('[');
    sm.push('a]');
    expect(sm.output).toBe('[a]');
    expect(sm.foundIndices).toHaveLength(0);
  });

  it('handles text + citation split', () => {
    sm.push('According to [');
    sm.push('2], the study...');
    expect(sm.output).toBe('According to [2], the study...');
    expect(sm.foundIndices).toEqual([2]);
  });
});

describe('CitationStateMachine — flush', () => {
  it('flushes buffered [ at end of stream', () => {
    const sm = new CitationStateMachine();
    sm.push('text [');
    const flushed = sm.flush();
    expect(flushed).toBe('[');
    expect(sm.output).toBe('text [');
  });

  it('returns empty string when nothing buffered', () => {
    const sm = new CitationStateMachine();
    sm.push('hello');
    const flushed = sm.flush();
    expect(flushed).toBe('');
  });
});

// ---------------------------------------------------------------------------
// lintCitations
// ---------------------------------------------------------------------------

describe('lintCitations — valid citations', () => {
  it('marks in-range citations as cite segments', () => {
    const { segments, validIndices, invalidIndices } = lintCitations(
      'Result [1] is important [3].',
      3,
    );
    expect(validIndices).toEqual(expect.arrayContaining([1, 3]));
    expect(invalidIndices).toHaveLength(0);
    const cites = segments.filter((s) => s.kind === 'cite');
    expect(cites).toHaveLength(2);
  });

  it('treats [0] as invalid (out of range — 1-based)', () => {
    const { invalidIndices } = lintCitations('See [0] for details.', 5);
    expect(invalidIndices).toContain(0);
  });

  it('treats [N+1] as invalid when only N sources exist', () => {
    const { invalidIndices } = lintCitations('As shown in [6].', 5);
    expect(invalidIndices).toContain(6);
  });

  it('returns only text segments when no markers present', () => {
    const { segments, validIndices, invalidIndices } = lintCitations(
      'No citations here.',
      5,
    );
    expect(segments).toHaveLength(1);
    expect(segments[0]?.kind).toBe('text');
    expect(validIndices).toHaveLength(0);
    expect(invalidIndices).toHaveLength(0);
  });

  it('handles empty answer text', () => {
    const { segments, validIndices, invalidIndices } = lintCitations('', 5);
    expect(segments).toHaveLength(0);
    expect(validIndices).toHaveLength(0);
    expect(invalidIndices).toHaveLength(0);
  });
});

describe('lintCitations — segment ordering', () => {
  it('produces segments in document order', () => {
    const { segments } = lintCitations('Start [1] middle [2] end.', 3);
    const kinds = segments.map((s) => s.kind);
    expect(kinds).toEqual(['text', 'cite', 'text', 'cite', 'text']);
  });

  it('handles citation at start of text', () => {
    const { segments } = lintCitations('[1] starts here.', 3);
    expect(segments[0]?.kind).toBe('cite');
  });

  it('handles citation at end of text', () => {
    const { segments } = lintCitations('Ends here [2]', 3);
    expect(segments[segments.length - 1]?.kind).toBe('cite');
  });
});

describe('lintCitations — invalid markers produce struck-through segments', () => {
  it('marks out-of-range as invalid kind', () => {
    const { segments } = lintCitations('See [9] for details.', 3);
    const invalid = segments.filter((s) => s.kind === 'invalid');
    expect(invalid).toHaveLength(1);
    expect(invalid[0]?.kind === 'invalid' && invalid[0].index).toBe(9);
  });

  it('mixes valid and invalid in same text', () => {
    const { segments, validIndices, invalidIndices } = lintCitations(
      'Valid [2] and invalid [9] here.',
      5,
    );
    expect(validIndices).toContain(2);
    expect(invalidIndices).toContain(9);
    expect(segments.filter((s) => s.kind === 'cite')).toHaveLength(1);
    expect(segments.filter((s) => s.kind === 'invalid')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// calcGroundingRatio
// ---------------------------------------------------------------------------

describe('calcGroundingRatio', () => {
  it('returns 1 for empty text (vacuously grounded)', () => {
    expect(calcGroundingRatio('', 5)).toBe(1);
  });

  it('returns 1 when all sentences have valid citations', () => {
    const text = 'Sentence one [1]. Sentence two [2]. Sentence three [3].';
    expect(calcGroundingRatio(text, 3)).toBe(1);
  });

  it('returns 0 when no sentence has a valid citation', () => {
    const text = 'No citations here. Nor here. Also not here.';
    expect(calcGroundingRatio(text, 3)).toBe(0);
  });

  it('computes partial ratio correctly', () => {
    // 2 of 4 sentences are grounded → 0.5
    const text = 'Grounded [1]. Grounded [2]. Not grounded. Not grounded.';
    const ratio = calcGroundingRatio(text, 3);
    expect(ratio).toBeCloseTo(0.5, 5);
  });

  it('does not count out-of-range citations as grounding', () => {
    // [9] is out of range for sourceCount=3 → sentence is ungrounded
    const text = 'Reference [9] is invalid. No grounding here.';
    expect(calcGroundingRatio(text, 3)).toBe(0);
  });

  it('splits on ! and ? as well as .', () => {
    const text = 'One [1]! Two [2]? Three [3].';
    expect(calcGroundingRatio(text, 3)).toBe(1);
  });
});

describe('isLowGrounding', () => {
  it('returns true when ratio < LOW_GROUNDING_THRESHOLD', () => {
    const text = 'No citation. Also none. Still none. Not here.';
    expect(isLowGrounding(text, 5)).toBe(true);
  });

  it('returns false when ratio >= LOW_GROUNDING_THRESHOLD', () => {
    const text = 'Cited [1]. Also cited [2].';
    expect(isLowGrounding(text, 3)).toBe(false);
  });

  it('LOW_GROUNDING_THRESHOLD is 0.5', () => {
    expect(LOW_GROUNDING_THRESHOLD).toBe(0.5);
  });
});
