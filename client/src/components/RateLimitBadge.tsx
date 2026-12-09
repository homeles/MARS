import React, { useEffect, useRef, useState } from 'react';
import { gql, useQuery, useSubscription } from '@apollo/client';
import { PulseIcon } from '@primer/octicons-react';

/**
 * GitHub API quota for the server's token, shown in the header.
 *
 * The server reads GitHub's x-ratelimit-* headers on every call it makes and
 * pushes changes over the existing WebSocket, so this costs no API calls.
 */

export const RATE_LIMIT_FIELDS = gql`
  fragment RateLimitFields on RateLimit {
    resource
    limit
    remaining
    used
    resetAt
    observedAt
  }
`;

const GET_RATE_LIMIT = gql`
  query GetRateLimit {
    rateLimit { ...RateLimitFields }
  }
  ${RATE_LIMIT_FIELDS}
`;

const RATE_LIMIT_SUB = gql`
  subscription OnRateLimitUpdated {
    rateLimitUpdated { ...RateLimitFields }
  }
  ${RATE_LIMIT_FIELDS}
`;

export interface RateLimit {
  resource: string;
  limit: number;
  remaining: number;
  used: number;
  resetAt: string;
  observedAt: string;
}

/** "in 23 min", "in 45 s". */
export function untilReset(resetAt: string, now: number = Date.now()): string {
  const ms = Date.parse(resetAt) - now;
  if (!Number.isFinite(ms) || ms <= 0) return 'now';
  const min = Math.round(ms / 60_000);
  return min >= 1 ? `in ${min} min` : `in ${Math.max(1, Math.round(ms / 1000))} s`;
}

export function quotaTone(remaining: number, limit: number): 'ok' | 'warn' | 'low' {
  const pct = limit > 0 ? remaining / limit : 1;
  return pct < 0.1 ? 'low' : pct < 0.25 ? 'warn' : 'ok';
}

const toneClass = {
  ok: { bar: 'bg-success', text: 'text-fg' },
  warn: { bar: 'bg-warning', text: 'text-warning' },
  low: { bar: 'bg-danger', text: 'text-danger' },
} as const;

/** Applies a reset that happened since the snapshot: the window is full again. */
const effective = (r: RateLimit, now: number): RateLimit =>
  Date.parse(r.resetAt) <= now ? { ...r, remaining: r.limit, used: 0 } : r;

const RateLimitBadge: React.FC = () => {
  const { data } = useQuery<{ rateLimit: RateLimit[] }>(GET_RATE_LIMIT, { fetchPolicy: 'cache-and-network' });
  const { data: live } = useSubscription<{ rateLimitUpdated: RateLimit[] }>(RATE_LIMIT_SUB);
  const [now, setNow] = useState(Date.now());
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Re-render every 30 s so "resets in" and a passed reset stay current.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const all = (live?.rateLimitUpdated?.length ? live.rateLimitUpdated : data?.rateLimit) ?? [];
  const limits = all.map((r) => effective(r, now));
  const gql = limits.find((r) => r.resource === 'graphql') ?? limits[0];
  if (!gql) return null;

  const tone = quotaTone(gql.remaining, gql.limit);
  const pct = gql.limit ? Math.round((gql.remaining / gql.limit) * 100) : 0;

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`GitHub API quota: ${gql.remaining.toLocaleString()} of ${gql.limit.toLocaleString()} left, resets ${untilReset(gql.resetAt, now)}`}
        title="GitHub API quota for the server's token"
        data-testid="rate-limit"
        className="inline-flex items-center gap-2 rounded-full border border-line bg-subtle px-2.5 py-1 text-xs text-muted hover:text-fg"
      >
        <PulseIcon size={12} className={toneClass[tone].text} />
        <span className={`font-medium tabular-nums ${toneClass[tone].text}`}>{gql.remaining.toLocaleString()}</span>
        <span className="hidden sm:inline">/ {gql.limit.toLocaleString()}</span>
        <span className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-line/70 xl:block" aria-hidden>
          <span className={`block h-full ${toneClass[tone].bar}`} style={{ width: `${pct}%` }} />
        </span>
      </button>

      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 w-72 rounded-xl border border-line bg-surface p-4 text-sm shadow-pop" role="dialog" aria-label="GitHub API quota">
          <p className="font-semibold text-fg">GitHub API quota</p>
          <p className="mt-0.5 text-xs text-muted">For the token in the server's configuration. Updated from GitHub's responses.</p>
          <dl className="mt-3 space-y-3">
            {limits.map((r) => {
              const t = quotaTone(r.remaining, r.limit);
              return (
                <div key={r.resource}>
                  <div className="flex items-baseline justify-between">
                    <dt className="text-xs font-medium text-muted">{r.resource === 'graphql' ? 'GraphQL' : r.resource === 'core' ? 'REST' : r.resource}</dt>
                    <dd className={`tabular-nums ${toneClass[t].text}`}>{r.remaining.toLocaleString()} <span className="text-muted">/ {r.limit.toLocaleString()}</span></dd>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line/70">
                    <div className={`h-full ${toneClass[t].bar}`} style={{ width: `${r.limit ? (r.remaining / r.limit) * 100 : 0}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-muted">{r.used.toLocaleString()} used · resets {untilReset(r.resetAt, now)}</p>
                </div>
              );
            })}
          </dl>
          {tone !== 'ok' && (
            <p className="mt-3 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">
              The watcher pauses below 200 remaining and resumes when the quota resets.
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default RateLimitBadge;
