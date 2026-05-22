/**
 * Main search page (M6.1 / M6.3 / M6.5).
 *
 * Desktop: two-column layout (answer left, sources right)
 * Mobile:  single-column (query → answer → sources stacked)
 *
 * All search state lives in the Zustand store — no duplicate useState here.
 */

'use client';

import { QueryBox } from '../components/QueryBox';
import { FilterBar } from '../components/FilterBar';
import { SourceSidebar } from '../components/SourceSidebar';
import { AnswerArea } from '../components/AnswerArea';

export default function SearchPage() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      {/* ── Query + Filters ──────────────────────────────────────────────── */}
      <div className="mb-4 flex flex-col gap-3">
        <QueryBox />
        <FilterBar />
      </div>

      {/* ── Two-column layout (desktop) / stacked (mobile) ──────────────── */}
      <div className="flex flex-col gap-6 lg:flex-row lg:gap-6">
        {/*
          Left / top column: answer area
          - flex-1 so it takes available space on desktop
          - full width on mobile
        */}
        <div className="flex-1 min-w-0">
          <AnswerArea />
        </div>

        {/*
          Right / bottom column: source sidebar
          - fixed width on desktop (w-80)
          - full width on mobile
        */}
        <div className="w-full lg:w-80 shrink-0">
          <SourceSidebar />
        </div>
      </div>
    </div>
  );
}
