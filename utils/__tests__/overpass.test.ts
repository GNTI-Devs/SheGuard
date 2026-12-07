import {
  FacilityFetchError,
  buildOverpassQuery,
  computeBackoffMs,
  describeFacilityFetchError,
  fetchFacilityElements,
  fetchWithRetry,
  parseRetryAfterMs,
  sleep,
} from '../overpass';

function response(
  status: number,
  body: unknown = {},
  headers: Record<string, string> = {}
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name] ?? null },
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  } as unknown as Response;
}

/** A fetch that returns (or throws) each scripted result in turn. */
function scriptedFetch(results: (Response | Error)[]) {
  const calls: RequestInit[] = [];
  const impl = jest.fn(async (_url: string, init: RequestInit) => {
    calls.push(init);
    const next = results.shift();
    if (!next) throw new Error('unexpected extra request');
    if (next instanceof Error) throw next;
    return next;
  });
  return { impl: impl as unknown as typeof fetch, mock: impl, calls };
}

function retryOptions(fetchImpl: typeof fetch) {
  const delays: number[] = [];
  return {
    delays,
    options: {
      fetchImpl,
      sleepImpl: async (ms: number) => {
        delays.push(ms);
      },
      random: () => 0.5,
      onRetry: jest.fn(),
    },
  };
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('buildOverpassQuery', () => {
  const query = buildOverpassQuery(6.5, 3.35);

  it('keeps the 15 km radius', () => {
    expect(query).toContain('(around:15000,6.5,3.35)');
  });

  it('queries only the documented facility categories, anchored', () => {
    expect(query).toContain('nwr["amenity"~"^(hospital|clinic|doctors)$"]');
    expect(query).toContain(
      'nwr["healthcare"~"^(hospital|clinic|doctor|birthing_centre|midwife)$"]'
    );
    expect(query).not.toMatch(/pharmacy|dentist|centre"/);
  });
});

describe('parseRetryAfterMs', () => {
  it('parses seconds and HTTP dates', () => {
    expect(parseRetryAfterMs('3')).toBe(3000);
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfterMs('Thu, 01 Jan 2026 00:00:05 GMT', now)).toBe(5000);
  });

  it('ignores missing or invalid values', () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs('soon')).toBeNull();
  });
});

describe('computeBackoffMs', () => {
  it('grows exponentially, is capped, and is jittered within [cap/2, cap]', () => {
    expect(computeBackoffMs(0, 1000, 4000, () => 0)).toBe(500);
    expect(computeBackoffMs(0, 1000, 4000, () => 1)).toBe(1000);
    expect(computeBackoffMs(1, 1000, 4000, () => 1)).toBe(2000);
    expect(computeBackoffMs(5, 1000, 4000, () => 1)).toBe(4000);
    expect(computeBackoffMs(5, 1000, 4000, () => 0)).toBe(2000);
  });
});

describe('fetchWithRetry', () => {
  it.each([429, 502, 503, 504])(
    'retries HTTP %i and then succeeds',
    async (status) => {
      const { impl, mock } = scriptedFetch([response(status), response(200)]);
      const { options, delays } = retryOptions(impl);
      const res = await fetchWithRetry('u', {}, options);
      expect(res.status).toBe(200);
      expect(mock).toHaveBeenCalledTimes(2);
      expect(delays).toEqual([750]);
    }
  );

  it.each([400, 401, 403, 404, 500])(
    'does not retry HTTP %i',
    async (status) => {
      const { impl, mock } = scriptedFetch([response(status)]);
      const { options, delays } = retryOptions(impl);
      await expect(fetchWithRetry('u', {}, options)).rejects.toMatchObject({
        kind: 'http',
        status,
      });
      expect(mock).toHaveBeenCalledTimes(1);
      expect(delays).toEqual([]);
    }
  );

  it('stops after the retry limit (3 requests in total)', async () => {
    const { impl, mock } = scriptedFetch([
      response(503),
      response(503),
      response(503),
    ]);
    const { options, delays } = retryOptions(impl);
    await expect(fetchWithRetry('u', {}, options)).rejects.toMatchObject({
      kind: 'unavailable',
      status: 503,
    });
    expect(mock).toHaveBeenCalledTimes(3);
    // Backoff with random=0.5: 0.75 x min(4000, 1000 x 2^n).
    expect(delays).toEqual([750, 1500]);
    expect(options.onRetry).toHaveBeenCalledTimes(2);
  });

  it('reports a persistent 429 as rate limiting', async () => {
    const { impl } = scriptedFetch([
      response(429),
      response(429),
      response(429),
    ]);
    const { options } = retryOptions(impl);
    await expect(fetchWithRetry('u', {}, options)).rejects.toMatchObject({
      kind: 'rate_limited',
    });
  });

  it('honours a short Retry-After', async () => {
    const { impl } = scriptedFetch([
      response(429, {}, { 'Retry-After': '2' }),
      response(200),
    ]);
    const { options, delays } = retryOptions(impl);
    await fetchWithRetry('u', {}, options);
    expect(delays).toEqual([2000]);
  });

  it('gives up at once when Retry-After is longer than the cap', async () => {
    const { impl, mock } = scriptedFetch([
      response(429, {}, { 'Retry-After': '120' }),
    ]);
    const { options, delays } = retryOptions(impl);
    await expect(fetchWithRetry('u', {}, options)).rejects.toMatchObject({
      kind: 'rate_limited',
    });
    expect(mock).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });

  it('retries network failures with a bound', async () => {
    const { impl, mock } = scriptedFetch([
      new TypeError('Network request failed'),
      new TypeError('Network request failed'),
      new TypeError('Network request failed'),
    ]);
    const { options } = retryOptions(impl);
    await expect(fetchWithRetry('u', {}, options)).rejects.toMatchObject({
      kind: 'network',
    });
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a request timeout', async () => {
    jest.useFakeTimers();
    try {
      const impl = jest.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new Error('aborted'))
            );
          })
      );
      const { options } = retryOptions(impl as unknown as typeof fetch);
      const promise = fetchWithRetry('u', {}, { ...options, timeoutMs: 1000 });
      const assertion = expect(promise).rejects.toMatchObject({
        kind: 'timeout',
      });
      jest.advanceTimersByTime(1000);
      await assertion;
      expect(impl).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops pending retries when the caller aborts', async () => {
    const controller = new AbortController();
    const { impl, mock } = scriptedFetch([response(503), response(200)]);
    const promise = fetchWithRetry(
      'u',
      {},
      {
        fetchImpl: impl,
        random: () => 0.5,
        signal: controller.signal,
        sleepImpl: (ms, signal) => {
          controller.abort();
          return sleep(ms, signal);
        },
      }
    );
    await expect(promise).rejects.toMatchObject({ kind: 'aborted' });
    expect(mock).toHaveBeenCalledTimes(1);
  });
});

describe('fetchFacilityElements', () => {
  it('returns elements and posts the query', async () => {
    const elements = [{ id: 1, lat: 1, lon: 2, tags: { amenity: 'clinic' } }];
    const { impl, calls } = scriptedFetch([response(200, { elements })]);
    await expect(
      fetchFacilityElements(6.5, 3.35, { fetchImpl: impl })
    ).resolves.toEqual(elements);
    expect(calls[0].method).toBe('POST');
    expect(String(calls[0].body)).toContain(
      encodeURIComponent('(around:15000,6.5,3.35)')
    );
  });

  it('treats an Overpass runtime-error remark as unavailable, not empty', async () => {
    const { impl } = scriptedFetch([
      response(200, {
        elements: [],
        remark: 'runtime error: Query timed out in "query" at line 1',
      }),
    ]);
    await expect(
      fetchFacilityElements(0, 0, { fetchImpl: impl })
    ).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('reports invalid JSON', async () => {
    const { impl } = scriptedFetch([response(200, new SyntaxError('bad'))]);
    await expect(
      fetchFacilityElements(0, 0, { fetchImpl: impl })
    ).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('logs retries without coordinates', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { impl } = scriptedFetch([
      response(503),
      response(200, { elements: [] }),
    ]);
    await fetchFacilityElements(6.123456, 3.987654, {
      fetchImpl: impl,
      sleepImpl: async () => {},
    });
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toMatch(/HTTP 503; retry 1\/2/);
    expect(logged).not.toMatch(/6\.12|3\.98/);
  });
});

describe('describeFacilityFetchError', () => {
  it('gives distinct messages per failure category', () => {
    const rate = describeFacilityFetchError(
      new FacilityFetchError('rate_limited', 'x', 429)
    );
    const busy = describeFacilityFetchError(
      new FacilityFetchError('unavailable', 'x', 503)
    );
    const timeout = describeFacilityFetchError(
      new FacilityFetchError('timeout', 'x')
    );
    const network = describeFacilityFetchError(
      new FacilityFetchError('network', 'x')
    );
    const http = describeFacilityFetchError(
      new FacilityFetchError('http', 'x', 400)
    );
    expect(rate.title).toBe('Too many requests');
    expect(busy.title).toBe('Facility service busy');
    expect(timeout.title).toBe('Facility service busy');
    expect(network.title).toBe('Connection problem');
    expect(http.title).toBe('Could not load facilities');
    expect(
      new Set([rate, busy, network, http].map((m) => m.message)).size
    ).toBe(4);
  });
});
