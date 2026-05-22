import { basename } from 'node:path';

import { toString } from 'mdast-util-to-string';
import { remark } from 'remark';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import type { Chunk } from '@qmd-search/core';

import { flattenFrontmatter, parseFrontmatter } from './frontmatter';
import { parseQmdOptions } from './qmd_options';
import { DEFAULT_MAX_TOKENS, estimateTokenCount, getLastParagraph, splitCodeBlock, splitProseBlocks } from './split';

interface NodeLike {
  type: string;
  depth?: number;
  value?: string;
  lang?: string | null;
  children?: NodeLike[];
}

export interface ChunkDocumentInput {
  filePath: string;
  fileHash: string;
  fileMtime: number;
  source: string;
  maxTokens?: number;
}

export interface ChunkDocumentResult {
  chunks: Chunk[];
  warnings: string[];
  meta: Record<string, unknown>;
  docTitle: string | null;
}

function fileStem(filePath: string): string {
  const name = basename(filePath);
  const dotIndex = name.lastIndexOf('.');
  return dotIndex >= 0 ? name.slice(0, dotIndex) : name;
}

function headingText(node: NodeLike): string {
  return toString(node as never).trim();
}

function headingPathFromStack(stack: Array<string | null>): string[] {
  return stack.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

function prefixParts(docTitle: string | null, headingPath: string[], filePath: string): string[] {
  if (docTitle) {
    return headingPath.length > 0 ? [docTitle, ...headingPath] : [docTitle];
  }

  if (headingPath.length > 0) {
    return headingPath;
  }

  return [fileStem(filePath)];
}

function normalizeCodeLang(lang: string | null | undefined): string | null {
  if (!lang) {
    return null;
  }

  const trimmed = lang.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed.slice(1, -1).trim().split(/\s+/)[0] ?? null;
  }

  return trimmed;
}

function makeEmbedText(prefix: string, overlap: string | null, content: string): string {
  const sections = [prefix];
  if (overlap) {
    sections.push(overlap);
  }
  sections.push(content);
  return sections.filter((part) => part.trim() !== '').join('\n\n');
}

function buildChunk(
  params: {
    filePath: string;
    fileHash: string;
    fileMtime: number;
    chunkIndex: number;
    headingPath: string[];
    docTitle: string | null;
    text: string;
    embedText: string;
    type: 'prose' | 'code';
    lang: string | null;
    meta: Record<string, unknown>;
  }
): Chunk {
  return {
    id: `${params.filePath}#${params.chunkIndex}`,
    filePath: params.filePath,
    fileMtime: params.fileMtime,
    fileHash: params.fileHash,
    chunkIndex: params.chunkIndex,
    type: params.type,
    lang: params.lang,
    headingPath: params.headingPath,
    docTitle: params.docTitle,
    text: params.text,
    embedText: params.embedText,
    tokenCount: estimateTokenCount(params.text),
    meta: params.meta,
  };
}

function isSerializableBlock(node: NodeLike): boolean {
  return ['paragraph', 'list', 'blockquote', 'table', 'image', 'math', 'inlineMath', 'definition', 'footnoteDefinition'].includes(node.type);
}

export function chunkMarkdownDocument(input: ChunkDocumentInput): ChunkDocumentResult {
  const parsed = parseFrontmatter(input.source);
  const markdownBody = parsed.content;
  const processor = remark().use(remarkParse).use(remarkGfm).use(remarkMath);
  const tree = processor.parse(markdownBody) as NodeLike;

  const warnings = [...parsed.warnings];
  const headingStack: Array<string | null> = [null, null, null];
  const chunks: Chunk[] = [];
  const proseBlocks: string[] = [];
  const maxTokens = input.maxTokens ?? DEFAULT_MAX_TOKENS;
  let docTitle = parsed.docTitle;
  let chunkIndex = 0;
  let inheritedFrontmatterPrefix = flattenFrontmatter(parsed.data);
  let pendingOverlap: string | null = null;

  const currentHeadingPath = () => headingPathFromStack(headingStack);
  const currentDocTitle = () => docTitle ?? fileStem(input.filePath);

  const flushProse = () => {
    if (proseBlocks.length === 0) {
      return;
    }

    const proseChunks = splitProseBlocks(proseBlocks, maxTokens);
    for (const proseChunk of proseChunks) {
      const headingPath = currentHeadingPath();
      const prefix = prefixParts(docTitle, headingPath, input.filePath).join(' > ');
      const shouldPrefixFrontmatter = inheritedFrontmatterPrefix.length > 0;
      const overlap = pendingOverlap;
      const embedText = makeEmbedText(
        prefix,
        shouldPrefixFrontmatter ? inheritedFrontmatterPrefix : overlap,
        proseChunk
      );

      chunks.push(
        buildChunk({
          filePath: input.filePath,
          fileHash: input.fileHash,
          fileMtime: input.fileMtime,
          chunkIndex: chunkIndex += 1,
          headingPath,
          docTitle: currentDocTitle(),
          text: proseChunk,
          embedText,
          type: 'prose',
          lang: null,
          meta: {
            ...parsed.data,
          },
        })
      );

      inheritedFrontmatterPrefix = '';
      pendingOverlap = getLastParagraph(proseChunk);
    }

    proseBlocks.length = 0;
  };

  const appendProse = (value: string) => {
    if (value.trim() !== '') {
      proseBlocks.push(value.trim());
    }
  };

  const walk = (node: NodeLike): void => {
    if (node.type === 'heading') {
      flushProse();
      const depth = Math.min(node.depth ?? 1, 3);
      headingStack[depth - 1] = headingText(node);
      for (let index = depth; index < headingStack.length; index += 1) {
        headingStack[index] = null;
      }
      if (depth === 1 && !docTitle) {
        docTitle = headingStack[0];
      }
      pendingOverlap = null;
      return;
    }

    if (isSerializableBlock(node)) {
      const text = toString(node as never).trim();
      if (text.length > 0) {
        appendProse(text);
      }
      return;
    }

    if (node.type === 'code') {
      flushProse();
      const isQmd = input.filePath.toLowerCase().endsWith('.qmd');
      const rawCode = node.value ?? '';
      const parsedCode = isQmd ? parseQmdOptions(rawCode) : { strippedCode: rawCode, options: {}, label: null, caption: null, warnings: [] as string[] };
      warnings.push(...parsedCode.warnings);

      const headingPath = parsedCode.label
        ? [...headingPathFromStack(headingStack), parsedCode.label]
        : headingPathFromStack(headingStack);

      const captionLine = parsedCode.caption ? `caption: ${parsedCode.caption}` : '';
      const prefix = prefixParts(docTitle, headingPath, input.filePath).join(' > ');
      const codeChunks = splitCodeBlock(parsedCode.strippedCode, maxTokens);

      for (const codeChunk of codeChunks) {
        chunks.push(
          buildChunk({
            filePath: input.filePath,
            fileHash: input.fileHash,
            fileMtime: input.fileMtime,
            chunkIndex: chunkIndex += 1,
            headingPath,
            docTitle: currentDocTitle(),
            text: codeChunk,
            embedText: makeEmbedText(prefix, null, captionLine ? `${captionLine}\n\n${codeChunk}` : codeChunk),
            type: 'code',
            lang: normalizeCodeLang(node.lang) ?? (isQmd ? 'qmd' : null),
            meta: {
              ...parsed.data,
              chunk_options: parsedCode.options,
            },
          })
        );
      }

      pendingOverlap = null;
      inheritedFrontmatterPrefix = '';
      return;
    }

    if (Array.isArray(node.children) && node.children.length > 0) {
      for (const child of node.children) {
        walk(child);
      }
      return;
    }
  };

  if (Array.isArray(tree.children)) {
    for (const child of tree.children) {
      walk(child);
    }
  }

  flushProse();

  if (chunks.length === 0) {
    const fallbackPrefix = prefixParts(docTitle, currentHeadingPath(), input.filePath).join(' > ');
    const fallbackText = markdownBody.trim();
    if (fallbackText !== '') {
      chunks.push(
        buildChunk({
          filePath: input.filePath,
          fileHash: input.fileHash,
          fileMtime: input.fileMtime,
          chunkIndex: 1,
          headingPath: currentHeadingPath(),
          docTitle: currentDocTitle(),
          text: fallbackText,
          embedText: makeEmbedText(fallbackPrefix, null, fallbackText),
          type: 'prose',
          lang: null,
          meta: { ...parsed.data },
        })
      );
    }
  }

  return {
    chunks,
    warnings,
    meta: {
      ...parsed.data,
      warnings,
    },
    docTitle: currentDocTitle(),
  };
}