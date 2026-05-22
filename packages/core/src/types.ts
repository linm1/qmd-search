export type ChunkType = 'prose' | 'code';

export type CodeLang = 'r' | 'python' | 'sas' | 'sql' | 'bash' | 'js' | 'ts' | 'xlsx' | string;

export interface Chunk {
  id: string;
  filePath: string;
  fileMtime: number;
  fileHash: string;
  chunkIndex: number;
  type: ChunkType;
  lang: CodeLang | null;
  headingPath: string[];
  docTitle: string | null;
  text: string;
  embedText: string;
  tokenCount: number;
  meta: Record<string, unknown>;
}

export interface SearchFilters {
  type?: ChunkType;
  lang?: CodeLang;
  docType?: string;
  study?: string;
  status?: string;
  pathPrefix?: string;
  pathGlob?: string;
}

export interface SearchRequest {
  query: string;
  queryVector: number[];
  filters?: SearchFilters;
  topK?: number;
}

export interface ScoredChunk extends Chunk {
  score: number;
  scoreBreakdown: {
    bm25Rank?: number;
    denseRank?: number;
    rrfScore: number;
    rerankScore?: number;
    recencyAdj: number;
  };
  cited?: boolean;
}

export interface SearchResponse {
  chunks: ScoredChunk[];
  rerankUsed: boolean;
  timingMs: { bm25: number; dense: number; rerank: number; total: number };
}