import matter from 'gray-matter';

const VALID_TYPES = new Set(['macro-doc', 'protocol', 'sap', 'spec', 'status', 'issue', 'note']);
const VALID_STATUSES = new Set(['draft', 'review', 'final', 'deprecated']);

export interface FrontmatterResult {
  meta: Record<string, unknown>;
  warnings: string[];
  docTitle: string | null;
}

export interface ParsedFrontmatter {
  content: string;
  data: Record<string, unknown>;
  warnings: string[];
  docTitle: string | null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateFrontmatter(data: Record<string, unknown>): FrontmatterResult {
  const warnings: string[] = [];
  const meta = { ...data };

  if (typeof data.title !== 'string') {
    warnings.push('missing recommended frontmatter field: title');
  }

  if (typeof data.type !== 'string') {
    warnings.push('missing recommended frontmatter field: type');
  } else if (!VALID_TYPES.has(data.type)) {
    warnings.push(`unknown frontmatter type: ${data.type}`);
  }

  if (typeof data.status !== 'string') {
    warnings.push('missing recommended frontmatter field: status');
  } else if (!VALID_STATUSES.has(data.status)) {
    warnings.push(`unknown frontmatter status: ${data.status}`);
  }

  if (data.study === undefined) {
    warnings.push('missing recommended frontmatter field: study');
  } else if (data.study !== null && typeof data.study !== 'string') {
    warnings.push(`frontmatter study should be a string or null, got ${typeof data.study}`);
  }

  if (data.date instanceof Date) {
    meta.date = data.date.toISOString().slice(0, 10);
  } else if (typeof data.date === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date)) {
      warnings.push(`frontmatter date should be in ISO 8601 format (YYYY-MM-DD), got: ${data.date}`);
    }
  } else {
    warnings.push('missing recommended frontmatter field: date');
  }

  if (data.authors === undefined) {
    warnings.push('missing recommended frontmatter field: authors');
  } else if (!isStringArray(data.authors)) {
    warnings.push('frontmatter authors should be an array of strings');
  }

  if (data.tags === undefined) {
    warnings.push('missing recommended frontmatter field: tags');
  } else if (!isStringArray(data.tags)) {
    warnings.push('frontmatter tags should be an array of strings');
  }

  return {
    meta,
    warnings,
    docTitle: typeof data.title === 'string' ? data.title : null,
  };
}

export function parseFrontmatter(source: string): ParsedFrontmatter {
  const result = matter(source);
  const data = isPlainObject(result.data) ? result.data : {};
  const validation = validateFrontmatter(data);

  return {
    content: result.content,
    data: validation.meta,
    warnings: validation.warnings,
    docTitle: validation.docTitle,
  };
}

function formatFrontmatterValue(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }

  if (Array.isArray(value) && value.every((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')) {
    return value.map((item) => String(item)).join(', ');
  }

  return JSON.stringify(value);
}

export function flattenFrontmatter(meta: Record<string, unknown>): string {
  const lines: string[] = [];

  for (const [key, value] of Object.entries(meta)) {
    const formatted = formatFrontmatterValue(value);
    if (formatted) {
      lines.push(`${key}: ${formatted}`);
    }
  }

  return lines.length > 0 ? `frontmatter:\n${lines.join('\n')}` : '';
}
