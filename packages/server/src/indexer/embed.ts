/**
 * Embed a batch of texts by calling the Python sidecar's /embed endpoint.
 *
 * @param texts       Array of strings to embed (up to 16 per call by convention).
 * @param extractorUrl Base URL for the Python sidecar, e.g. "http://127.0.0.1:7333".
 * @returns           Array of float vectors, one per input text (each length 1024).
 * @throws            On non-200 HTTP status or network error.
 */
export async function embedBatch(texts: string[], extractorUrl: string): Promise<number[][]> {
  const url = `${extractorUrl}/embed`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texts }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '<no body>');
    throw new Error(
      `embedBatch: sidecar returned HTTP ${response.status} from ${url}: ${body}`,
    );
  }

  const json = (await response.json()) as { vectors: number[][] };

  if (!Array.isArray(json.vectors)) {
    throw new Error(`embedBatch: unexpected response shape from ${url} — missing 'vectors' array`);
  }

  if (json.vectors.length !== texts.length) {
    throw new Error(
      `embedBatch: expected ${texts.length} vectors, got ${json.vectors.length} from ${url}`,
    );
  }

  return json.vectors;
}
