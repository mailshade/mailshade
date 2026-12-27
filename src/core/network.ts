export const NETWORK_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Run a complete network operation (request plus body consumption) with a
 * wall-clock bound even when a custom implementation ignores AbortSignal.
 */
export async function runWithNetworkTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number = NETWORK_REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('network-request-timeout'));
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function fetchWithTimeout(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs: number = NETWORK_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  return runWithNetworkTimeout(
    (signal) =>
      fetchImpl(input, {
        ...init,
        signal,
      }),
    timeoutMs,
  );
}
