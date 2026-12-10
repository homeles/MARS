import axios, { AxiosResponse } from 'axios';
import { pubsub } from '../pubsub';

/**
 * GitHub API quota, read from the `x-ratelimit-*` headers of every GitHub
 * response the server receives.
 *
 * GraphQL and REST have separate primary limits (`x-ratelimit-resource` is
 * `graphql` or `core`), so each resource is tracked on its own. Nothing here
 * calls GitHub: the numbers come for free with the calls MARS already makes,
 * and `refreshRateLimit` asks GitHub only when nothing has been recorded yet.
 */

export const RATE_LIMIT_UPDATED = 'RATE_LIMIT_UPDATED';

export interface RateLimitSnapshot {
  resource: string;
  limit: number;
  remaining: number;
  used: number;
  resetAt: string;
  observedAt: string;
}

const snapshots = new Map<string, RateLimitSnapshot>();
let lastPublished = 0;

const header = (h: Record<string, unknown>, name: string): string | undefined => {
  const v = h[name] ?? h[name.toLowerCase()];
  return v === undefined || v === null ? undefined : String(v);
};

/** Records the quota from one GitHub response. Returns the snapshot, or null if the response had no quota headers. */
export function recordRateLimit(headers: Record<string, unknown> | undefined, now: Date = new Date()): RateLimitSnapshot | null {
  if (!headers) return null;
  const limit = Number(header(headers, 'x-ratelimit-limit'));
  const remaining = Number(header(headers, 'x-ratelimit-remaining'));
  const reset = Number(header(headers, 'x-ratelimit-reset'));
  if (!Number.isFinite(limit) || !Number.isFinite(remaining) || !Number.isFinite(reset)) return null;

  const snap: RateLimitSnapshot = {
    resource: header(headers, 'x-ratelimit-resource') || 'graphql',
    limit,
    remaining,
    used: Number(header(headers, 'x-ratelimit-used') ?? limit - remaining),
    resetAt: new Date(reset * 1000).toISOString(),
    observedAt: now.toISOString(),
  };

  // GitHub can answer one token from two backends whose windows reset a few
  // seconds apart (seen: 4,975 left resetting 23:39:04 interleaved with 4,994
  // left resetting 23:38:52). Keep the most conservative reading until its
  // window has reset, so the number never jumps up mid-window.
  const prev = snapshots.get(snap.resource);
  if (prev && Date.parse(prev.resetAt) > now.getTime() && prev.remaining < snap.remaining) {
    prev.observedAt = snap.observedAt;
    return prev;
  }
  snapshots.set(snap.resource, snap);

  // Bursts (a sync makes many calls per second) publish at most once a second.
  if (now.getTime() - lastPublished >= 1000) {
    lastPublished = now.getTime();
    void pubsub.publish(RATE_LIMIT_UPDATED, { rateLimitUpdated: getRateLimits() });
  }
  return snap;
}

/** Current quota per resource, GraphQL first. Windows that have already reset are reported as full. */
export function getRateLimits(now: Date = new Date()): RateLimitSnapshot[] {
  return [...snapshots.values()]
    .map((s) => (Date.parse(s.resetAt) <= now.getTime() ? { ...s, remaining: s.limit, used: 0 } : s))
    .sort((a, b) => (a.resource === 'graphql' ? -1 : b.resource === 'graphql' ? 1 : a.resource.localeCompare(b.resource)));
}

export function getRateLimit(resource = 'graphql', now: Date = new Date()): RateLimitSnapshot | undefined {
  return getRateLimits(now).find((s) => s.resource === resource);
}

/** For tests. */
export function resetRateLimits(): void {
  snapshots.clear();
  lastPublished = 0;
}

const isGithubApi = (url?: string, baseURL?: string) => {
  const full = `${baseURL ?? ''}${url ?? ''}`;
  return /^https:\/\/api\.github\.com\//.test(full);
};

let installed = false;

/**
 * Reads the quota headers from every response to api.github.com, including
 * error responses (a 403 for a secondary limit still carries them).
 */
export function installRateLimitTracking(): void {
  if (installed) return;
  installed = true;
  axios.interceptors.response.use(
    (res: AxiosResponse) => {
      if (isGithubApi(res.config?.url, res.config?.baseURL)) recordRateLimit(res.headers as Record<string, unknown>);
      return res;
    },
    (err) => {
      const res = err?.response as AxiosResponse | undefined;
      if (res && isGithubApi(res.config?.url, res.config?.baseURL)) recordRateLimit(res.headers as Record<string, unknown>);
      return Promise.reject(err);
    },
  );
}

/**
 * Asks GitHub for the quota when nothing has been recorded since the server
 * started. `GET /rate_limit` does not count against the limit.
 */
export async function refreshRateLimit(token: string): Promise<RateLimitSnapshot[]> {
  if (!token) return getRateLimits();
  try {
    const res = await axios.get('https://api.github.com/rate_limit', {
      headers: { Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      timeout: 10_000,
    });
    const now = new Date();
    for (const [resource, r] of Object.entries((res.data?.resources ?? {}) as Record<string, { limit: number; remaining: number; reset: number; used: number }>)) {
      if (resource !== 'graphql' && resource !== 'core') continue;
      snapshots.set(resource, {
        resource,
        limit: r.limit,
        remaining: r.remaining,
        used: r.used,
        resetAt: new Date(r.reset * 1000).toISOString(),
        observedAt: now.toISOString(),
      });
    }
    void pubsub.publish(RATE_LIMIT_UPDATED, { rateLimitUpdated: getRateLimits(now) });
  } catch {
    /* the header stays empty; the next GitHub call fills it */
  }
  return getRateLimits();
}
