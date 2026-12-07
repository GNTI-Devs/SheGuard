/**
 * Fetches healthcare facilities from the public Overpass API with a small,
 * bounded retry for temporary failures.
 */
import type { OverpassElement } from './facilityTags';

export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
export const SEARCH_RADIUS_KM = 15;
const USER_AGENT =
  'SheGuardAI/1.0 (maternal health companion; contact: support@sheguard.org)';

/**
 * Facility categories, following the OSM wiki:
 * - amenity=hospital | clinic | doctors (a doctor's practice)
 * - healthcare=hospital | clinic | doctor, plus the maternity-specific
 *   healthcare=birthing_centre and healthcare=midwife, which are documented
 *   without an amenity tag and would otherwise be missed.
 * Values are anchored so unrelated values that merely contain these words
 * are not matched.
 */
export function buildOverpassQuery(
  lat: number,
  lng: number,
  radiusKm: number = SEARCH_RADIUS_KM
): string {
  const around = `(around:${radiusKm * 1000},${lat},${lng})`;
  return (
    '[out:json][timeout:25];(' +
    `nwr["amenity"~"^(hospital|clinic|doctors)$"]${around};` +
    `nwr["healthcare"~"^(hospital|clinic|doctor|birthing_centre|midwife)$"]${around};` +
    ');out center;'
  );
}

/** Responses worth retrying: rate limiting and temporary server overload. */
export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([
  429, 502, 503, 504,
]);

export const DEFAULT_RETRY = {
  /** Retries after the first attempt, so at most 3 requests in total. */
  maxRetries: 2,
  baseDelayMs: 1000,
  maxDelayMs: 4000,
  /** A longer Retry-After is not waited for; the user is told to try later. */
  maxRetryAfterMs: 10000,
  /** Per attempt. Above Overpass's own 25 s query timeout. */
  timeoutMs: 35000,
};

export type FacilityFetchErrorKind =
  | 'rate_limited'
  | 'unavailable'
  | 'timeout'
  | 'network'
  | 'http'
  | 'invalid_response'
  | 'aborted';

export class FacilityFetchError extends Error {
  readonly kind: FacilityFetchErrorKind;
  readonly status?: number;

  constructor(kind: FacilityFetchErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'FacilityFetchError';
    this.kind = kind;
    this.status = status;
  }
}

/** Parses Retry-After (seconds or an HTTP date) into milliseconds, or null. */
export function parseRetryAfterMs(
  value: string | null | undefined,
  now: number = Date.now()
): number | null {
  if (!value) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const date = Date.parse(text);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now);
}

/**
 * Capped exponential backoff with jitter: a random delay between half and
 * all of min(maxDelay, baseDelay * 2^retryIndex).
 */
export function computeBackoffMs(
  retryIndex: number,
  baseDelayMs: number = DEFAULT_RETRY.baseDelayMs,
  maxDelayMs: number = DEFAULT_RETRY.maxDelayMs,
  random: () => number = Math.random
): number {
  const cap = Math.min(maxDelayMs, baseDelayMs * 2 ** retryIndex);
  return Math.round(cap / 2 + random() * (cap / 2));
}

function abortedError(): FacilityFetchError {
  return new FacilityFetchError('aborted', 'Request cancelled');
}

/** Waits `ms`, or rejects early when the signal is aborted. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort);
  });
}

export interface RetryInfo {
  retry: number;
  maxRetries: number;
  delayMs: number;
  reason: string;
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxRetryAfterMs?: number;
  timeoutMs?: number;
  /** Aborting cancels the current attempt and any pending retries. */
  signal?: AbortSignal;
  onRetry?: (info: RetryInfo) => void;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

async function fetchOnce(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onOuterAbort = () => controller.abort();
  outerSignal?.addEventListener('abort', onOuterAbort);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (outerSignal?.aborted) throw abortedError();
    if (timedOut) {
      throw new FacilityFetchError(
        'timeout',
        `No response within ${timeoutMs / 1000}s`
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * fetch() with a strictly bounded retry:
 * - retries HTTP 429/502/503/504 and network failures, at most `maxRetries`
 *   times, with capped exponential backoff and jitter;
 * - honours a valid Retry-After up to `maxRetryAfterMs`, and gives up
 *   immediately when the server asks for a longer wait;
 * - never retries other HTTP errors (400, 401, 403, 404, …), timeouts or
 *   cancelled requests.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: RetryOptions = {}
): Promise<Response> {
  const opts = { ...DEFAULT_RETRY, ...options };
  const fetchImpl = options.fetchImpl ?? fetch;
  const wait = options.sleepImpl ?? sleep;
  const random = options.random ?? Math.random;

  for (let attempt = 0; ; attempt++) {
    if (opts.signal?.aborted) throw abortedError();
    const canRetry = attempt < opts.maxRetries;
    const backoff = () =>
      computeBackoffMs(attempt, opts.baseDelayMs, opts.maxDelayMs, random);

    let response: Response;
    try {
      response = await fetchOnce(
        fetchImpl,
        url,
        init,
        opts.timeoutMs,
        opts.signal
      );
    } catch (err) {
      if (err instanceof FacilityFetchError) throw err; // timeout or cancelled
      if (!canRetry) {
        throw new FacilityFetchError('network', 'Network request failed');
      }
      const delayMs = backoff();
      options.onRetry?.({
        retry: attempt + 1,
        maxRetries: opts.maxRetries,
        delayMs,
        reason: 'network error',
      });
      await wait(delayMs, opts.signal);
      continue;
    }

    if (response.ok) return response;

    const { status } = response;
    if (!RETRYABLE_STATUSES.has(status)) {
      throw new FacilityFetchError('http', `HTTP ${status}`, status);
    }
    const kind = status === 429 ? 'rate_limited' : 'unavailable';
    if (!canRetry) throw new FacilityFetchError(kind, `HTTP ${status}`, status);

    const retryAfterMs = parseRetryAfterMs(
      response.headers?.get?.('Retry-After')
    );
    if (retryAfterMs !== null && retryAfterMs > opts.maxRetryAfterMs) {
      throw new FacilityFetchError(
        kind,
        `HTTP ${status}; Retry-After ${Math.round(retryAfterMs / 1000)}s`,
        status
      );
    }
    const delayMs = retryAfterMs ?? backoff();
    options.onRetry?.({
      retry: attempt + 1,
      maxRetries: opts.maxRetries,
      delayMs,
      reason: `HTTP ${status}`,
    });
    await wait(delayMs, opts.signal);
  }
}

/**
 * Overpass answers some overload conditions with HTTP 200 and a `remark`
 * (e.g. "runtime error: Query timed out"). Treat those as a temporary
 * failure rather than as "no facilities found".
 */
const OVERPASS_ERROR_REMARK = /runtime error|timed out|out of memory/i;

/** Fetches facility elements around a point. Does not log coordinates. */
export async function fetchFacilityElements(
  lat: number,
  lng: number,
  options: RetryOptions = {}
): Promise<OverpassElement[]> {
  const response = await fetchWithRetry(
    OVERPASS_URL,
    {
      method: 'POST',
      body: 'data=' + encodeURIComponent(buildOverpassQuery(lat, lng)),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
    },
    {
      onRetry: ({ retry, maxRetries, delayMs, reason }) =>
        console.warn(
          `[Hospitals] Overpass ${reason}; retry ${retry}/${maxRetries} in ${delayMs} ms`
        ),
      ...options,
    }
  );

  let data: { elements?: unknown; remark?: unknown };
  try {
    data = await response.json();
  } catch {
    throw new FacilityFetchError(
      'invalid_response',
      'Overpass response was not valid JSON'
    );
  }
  if (
    typeof data?.remark === 'string' &&
    OVERPASS_ERROR_REMARK.test(data.remark)
  ) {
    throw new FacilityFetchError('unavailable', 'Overpass reported an error');
  }
  return Array.isArray(data?.elements)
    ? (data.elements as OverpassElement[])
    : [];
}

/** User-facing alert text for each failure category. */
export function describeFacilityFetchError(error: unknown): {
  title: string;
  message: string;
} {
  const kind = error instanceof FacilityFetchError ? error.kind : 'network';
  switch (kind) {
    case 'rate_limited':
      return {
        title: 'Too many requests',
        message:
          'The OpenStreetMap facility service is limiting requests right now. Please wait a minute, then tap refresh.',
      };
    case 'unavailable':
    case 'timeout':
      return {
        title: 'Facility service busy',
        message:
          'The OpenStreetMap facility service is temporarily overloaded or unavailable. Please try again in a few minutes.',
      };
    case 'network':
      return {
        title: 'Connection problem',
        message:
          'Could not reach the facility service. Check your internet connection and try again.',
      };
    default:
      return {
        title: 'Could not load facilities',
        message:
          'The facility service returned an unexpected response. Please try again later.',
      };
  }
}
