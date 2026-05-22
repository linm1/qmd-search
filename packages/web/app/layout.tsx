/**
 * Root layout (M6.1).
 *
 * - Imports Tailwind v4 tokens via globals.css
 * - Mounts TopBar (fixed at top)
 * - Pads the page content below the topbar
 */

import type { Metadata } from 'next';
import './globals.css';
import { TopBar } from '../components/TopBar';
import { FailedFilesModal } from '../components/FailedFilesModal';
import { ModelLoader } from '../components/ModelLoader';
import { JobToast } from '../components/JobToast';
import { StatusProvider } from '../components/StatusProvider';

export const metadata: Metadata = {
  title: 'qmd-search',
  description: 'Local document search and Q&A',
};

interface RootLayoutProps {
  children: React.ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        {/*
          StatusProvider wires up index status polling and WebGPU detection.
          It must be inside the body so hooks execute client-side.
        */}
        <StatusProvider>
          {/* First-load overlay — only visible during 'loading' or 'warming' */}
          <ModelLoader />

          {/* Fixed top bar */}
          <TopBar />

          {/* Page content — offset below the 3rem topbar */}
          <main className="pt-12 min-h-screen">
            {children}
          </main>

          {/* Global overlays */}
          <FailedFilesModal />
          <JobToast />
        </StatusProvider>
      </body>
    </html>
  );
}
