import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithTimeout, runWithNetworkTimeout } from '../network';

afterEach(() => {
  vi.useRealTimers();
});

describe('fetchWithTimeout', () => {
  it('passes an abort signal and returns a timely response', async () => {
    const response = new Response('{}', { status: 200 });
    const fetchMock = vi.fn(async () => response);

    await expect(fetchWithTimeout(fetchMock, 'https://example.test/', {}, 100)).resolves.toBe(
      response,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.test/',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('rejects and aborts when a fetch implementation never settles', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>(() => {
          signal = init?.signal ?? undefined;
        }),
    );

    const pending = fetchWithTimeout(fetchMock, 'https://example.test/', {}, 25);
    const rejected = expect(pending).rejects.toThrow('network-request-timeout');
    await vi.advanceTimersByTimeAsync(25);

    await rejected;
    expect(signal?.aborted).toBe(true);
  });

  it('keeps the deadline active while the response body is being consumed', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return {
        json: async () => new Promise<unknown>(() => {}),
      } as Response;
    });

    const pending = runWithNetworkTimeout(async (operationSignal) => {
      const response = await fetchMock('https://example.test/', { signal: operationSignal });
      return response.json();
    }, 25);
    const rejected = expect(pending).rejects.toThrow('network-request-timeout');
    await vi.advanceTimersByTimeAsync(25);

    await rejected;
    expect(signal?.aborted).toBe(true);
  });
});
