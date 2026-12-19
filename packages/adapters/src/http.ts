export type FetchImplementation = typeof fetch;

export async function fetchJson(
  fetcher: FetchImplementation,
  url: URL,
  timeoutMs: number,
  headers?: Record<string, string>
): Promise<unknown> {
  const response = await fetcher(url, { ...(headers ? { headers } : {}), signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`GET ${url.hostname} returned HTTP ${response.status}`);
  return response.json();
}
