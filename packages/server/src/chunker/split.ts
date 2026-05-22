export const DEFAULT_MAX_TOKENS = 512;
export const DEFAULT_OVERLAP_TOKENS = 32;
export const DEFAULT_OVERLAP_BLOCK_TOKENS = 100;

export function estimateTokenCount(text: string): number {
  let asciiChars = 0;
  let cjkChars = 0;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0xf900 && code <= 0xfaff)) {
      cjkChars += 1;
    } else {
      asciiChars += 1;
    }
  }

  return Math.max(1, Math.ceil(asciiChars / 4) + Math.ceil(cjkChars * 1.5));
}

export function splitIntoSentences(paragraph: string): string[] {
  const sentences = paragraph.match(/[^.!?。！？\r\n]+[.!?。！？]?\s*/gu);
  if (sentences && sentences.length > 0) {
    return sentences;
  }

  return paragraph.trim() === '' ? [] : [paragraph];
}

function findPrefixByTokens(text: string, maxTokens: number): number {
  let low = 0;
  let high = text.length;
  let best = 0;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (estimateTokenCount(text.slice(0, mid)) <= maxTokens) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return Math.max(1, best);
}

function findSuffixByTokens(text: string, maxTokens: number): string {
  let low = 0;
  let high = text.length;
  let best = 0;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = text.slice(text.length - mid);
    if (estimateTokenCount(candidate) <= maxTokens) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return best > 0 ? text.slice(text.length - best) : '';
}

export function hardSplitWithOverlap(text: string, maxTokens = DEFAULT_MAX_TOKENS, overlapTokens = DEFAULT_OVERLAP_TOKENS): string[] {
  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (estimateTokenCount(remaining) <= maxTokens) {
      chunks.push(remaining);
      break;
    }

    const prefixLength = findPrefixByTokens(remaining, maxTokens);
    const currentChunk = remaining.slice(0, prefixLength);
    chunks.push(currentChunk);

    const overlap = overlapTokens > 0 ? findSuffixByTokens(currentChunk, overlapTokens) : '';
    remaining = overlap ? `${overlap}${remaining.slice(prefixLength)}` : remaining.slice(prefixLength);
  }

  return chunks;
}

function hardSplitNoOverlap(text: string, maxTokens = DEFAULT_MAX_TOKENS): string[] {
  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (estimateTokenCount(remaining) <= maxTokens) {
      chunks.push(remaining);
      break;
    }

    const prefixLength = findPrefixByTokens(remaining, maxTokens);
    chunks.push(remaining.slice(0, prefixLength));
    remaining = remaining.slice(prefixLength);
  }

  return chunks;
}

export function splitOversizedParagraph(paragraph: string, maxTokens = DEFAULT_MAX_TOKENS): string[] {
  const sentences = splitIntoSentences(paragraph);
  if (sentences.length === 0) {
    return [];
  }

  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    if (current.trim() !== '') {
      chunks.push(current.trimEnd());
      current = '';
    }
  };

  for (const sentence of sentences) {
    if (estimateTokenCount(sentence) > maxTokens) {
      flush();
      chunks.push(...hardSplitWithOverlap(sentence, maxTokens, DEFAULT_OVERLAP_TOKENS));
      continue;
    }

    const next = current === '' ? sentence : `${current}${sentence}`;
    if (estimateTokenCount(next) > maxTokens && current !== '') {
      flush();
      current = sentence;
    } else {
      current = next;
    }
  }

  flush();
  return chunks;
}

export function splitProseBlocks(blocks: string[], maxTokens = DEFAULT_MAX_TOKENS): string[] {
  const chunks: string[] = [];
  let currentBlocks: string[] = [];
  let currentTokenBudget = 0;

  const flush = () => {
    if (currentBlocks.length > 0) {
      chunks.push(currentBlocks.join('\n\n'));
      currentBlocks = [];
      currentTokenBudget = 0;
    }
  };

  for (const block of blocks) {
    const blockTokens = estimateTokenCount(block);

    if (blockTokens > maxTokens) {
      flush();
      chunks.push(...splitOversizedParagraph(block, maxTokens));
      continue;
    }

    const separatorTokens = currentBlocks.length > 0 ? estimateTokenCount('\n\n') : 0;
    if (currentBlocks.length > 0 && currentTokenBudget + separatorTokens + blockTokens > maxTokens) {
      flush();
    }

    currentBlocks.push(block);
    currentTokenBudget += blockTokens + (currentBlocks.length > 1 ? separatorTokens : 0);
  }

  flush();
  return chunks;
}

export function splitCodeBlock(code: string, maxTokens = DEFAULT_MAX_TOKENS): string[] {
  const lines = code.split(/\r?\n/);
  const chunks: string[] = [];
  let currentLines: string[] = [];
  let currentTokens = 0;

  const flush = () => {
    if (currentLines.length > 0) {
      chunks.push(currentLines.join('\n'));
      currentLines = [];
      currentTokens = 0;
    }
  };

  for (const line of lines) {
    const lineTokens = estimateTokenCount(line);
    if (lineTokens > maxTokens) {
      flush();
      chunks.push(...hardSplitNoOverlap(line, maxTokens));
      continue;
    }

    if (currentLines.length > 0 && currentTokens + lineTokens > maxTokens) {
      flush();
    }

    currentLines.push(line);
    currentTokens += lineTokens;
  }

  flush();
  return chunks;
}

export function getLastParagraph(text: string, maxParagraphTokens = DEFAULT_OVERLAP_BLOCK_TOKENS): string {
  const paragraphs = text.split(/\n\s*\n/g).map((part) => part.trim()).filter((part) => part.length > 0);
  for (let index = paragraphs.length - 1; index >= 0; index -= 1) {
    if (estimateTokenCount(paragraphs[index]) <= maxParagraphTokens) {
      return paragraphs[index];
    }
  }

  return '';
}
