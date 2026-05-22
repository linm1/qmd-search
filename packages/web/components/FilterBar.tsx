/**
 * Inline filter controls (M6.3).
 *
 * Renders dropdowns and text inputs for:
 *   type, lang, docType, study, status, pathPrefix / pathGlob
 *
 * Distinct values for docType, study, status are sourced from
 * /index/status → distinctValues and kept in the store.
 */

'use client';

import { ChangeEvent } from 'react';

import type { SearchFilters, ChunkType, CodeLang } from '@qmd-search/core';

import {
  useChatStore,
  selectFilters,
  selectDistinctValues,
} from '../store/chat';

const CHUNK_TYPES: { label: string; value: ChunkType | '' }[] = [
  { label: 'All types', value: '' },
  { label: 'Prose', value: 'prose' },
  { label: 'Code', value: 'code' },
];

const CODE_LANGS: { label: string; value: CodeLang | '' }[] = [
  { label: 'All langs', value: '' },
  { label: 'R', value: 'r' },
  { label: 'Python', value: 'python' },
  { label: 'SAS', value: 'sas' },
  { label: 'SQL', value: 'sql' },
  { label: 'Bash', value: 'bash' },
  { label: 'JavaScript', value: 'js' },
  { label: 'TypeScript', value: 'ts' },
  { label: 'Excel', value: 'xlsx' },
];

// Shared select className
const SELECT_CLS =
  'rounded border border-(--color-border) bg-white px-2 py-1 text-xs text-(--color-text) ' +
  'hover:border-(--color-accent)/50 focus:border-(--color-accent) focus:outline-none ' +
  'focus:ring-1 focus:ring-(--color-accent)/30 transition-colors';

const INPUT_CLS =
  'rounded border border-(--color-border) bg-white px-2 py-1 text-xs text-(--color-text) ' +
  'placeholder:text-(--color-text-muted) hover:border-(--color-accent)/50 ' +
  'focus:border-(--color-accent) focus:outline-none focus:ring-1 focus:ring-(--color-accent)/30 transition-colors';

export function FilterBar() {
  const filters = useChatStore(selectFilters);
  const distinctValues = useChatStore(selectDistinctValues);
  const setFilters = useChatStore((s) => s.setFilters);
  const clearFilters = useChatStore((s) => s.clearFilters);

  const hasActiveFilters = Object.values(filters).some(
    (v) => v !== undefined && v !== '',
  );

  function onSelectChange(
    field: keyof SearchFilters,
    e: ChangeEvent<HTMLSelectElement>,
  ) {
    const value = e.target.value;
    setFilters({ [field]: value === '' ? undefined : value });
  }

  function onInputChange(
    field: keyof SearchFilters,
    e: ChangeEvent<HTMLInputElement>,
  ) {
    const value = e.target.value;
    setFilters({ [field]: value === '' ? undefined : value });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Type */}
      <select
        value={filters.type ?? ''}
        onChange={(e) => onSelectChange('type', e)}
        className={SELECT_CLS}
        aria-label="Filter by chunk type"
      >
        {CHUNK_TYPES.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>

      {/* Lang */}
      <select
        value={filters.lang ?? ''}
        onChange={(e) => onSelectChange('lang', e)}
        className={SELECT_CLS}
        aria-label="Filter by code language"
      >
        {CODE_LANGS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>

      {/* Doc type (from distinctValues) */}
      <select
        value={filters.docType ?? ''}
        onChange={(e) => onSelectChange('docType', e)}
        className={SELECT_CLS}
        aria-label="Filter by document type"
      >
        <option value="">All doc types</option>
        {distinctValues.docType.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>

      {/* Study */}
      <select
        value={filters.study ?? ''}
        onChange={(e) => onSelectChange('study', e)}
        className={SELECT_CLS}
        aria-label="Filter by study"
      >
        <option value="">All studies</option>
        {distinctValues.study.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>

      {/* Status */}
      <select
        value={filters.status ?? ''}
        onChange={(e) => onSelectChange('status', e)}
        className={SELECT_CLS}
        aria-label="Filter by status"
      >
        <option value="">All statuses</option>
        {distinctValues.status.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>

      {/* Path prefix */}
      <input
        type="text"
        value={filters.pathPrefix ?? ''}
        placeholder="Path prefix…"
        onChange={(e) => onInputChange('pathPrefix', e)}
        className={`${INPUT_CLS} w-32`}
        aria-label="Filter by path prefix"
      />

      {/* Path glob */}
      <input
        type="text"
        value={filters.pathGlob ?? ''}
        placeholder="Path glob…"
        onChange={(e) => onInputChange('pathGlob', e)}
        className={`${INPUT_CLS} w-32`}
        aria-label="Filter by path glob"
      />

      {/* Clear all */}
      {hasActiveFilters && (
        <button
          type="button"
          onClick={clearFilters}
          className="rounded px-2 py-1 text-xs text-(--color-text-muted) hover:text-(--color-danger) hover:bg-red-50 transition-colors"
          aria-label="Clear all filters"
        >
          Clear filters
        </button>
      )}
    </div>
  );
}
