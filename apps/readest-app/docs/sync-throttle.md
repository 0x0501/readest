# Sync API throttle

`src/libs/syncThrottle.ts` can limit repeated sync requests and downloads per
account. Both limits are optional and disabled in the personal deployment by default.

## Tiers

| Tier | Counts | Applies to | Limit | When exceeded |
| --- | --- | --- | --- | --- |
| Burst | requests | every `/api/sync*` route (sync, replicas, replica keys, vocabulary) | `SYNC_RATE_LIMITER` binding configured with a 60-second window | `429`, `Retry-After: 60` |
| Volume | bytes of `GET /api/sync` response bodies | pulls only | `SYNC_PULL_DAILY_BUDGET_MB` per UTC day | pulls answer `429` until UTC midnight, `Retry-After` set to match; pushes keep working |

Every `429` also carries the wait as `retryAfter` (seconds) in its JSON body,
for clients that cannot read response headers.

The Worker uses the authenticated user ID for both limits. Cloudflare counts
requests separately at each location.

With a daily budget enabled, each pull of at least 64 KiB of UTF-8 data adds
its size rounded up to whole KiB to the account's `sync_pull_kb` counter.
`trackUsage` updates `usage_stats` in PostgreSQL through Drizzle. Smaller
pulls leave the counter unchanged.

Once the counter exceeds the budget, the Worker caches the block until UTC
midnight. All isolates at the same Cloudflare location share the block through
the Cache API. Pulls already in flight can finish. Another location learns of
the block when it next charges the account for a large pull.

## Clients

- The app retries at the next sync. The `RATE_LIMITED` error code tells the
  replica client to keep the rows queued.
- The KOReader plugin treats `429` as an ordinary sync error.
- The Calibre plugin stops the job and says when to try again.

## Configuration and monitoring

- Set `SYNC_PULL_DAILY_BUDGET_MB` to a positive number of MiB per UTC day.
  Unset it to lift existing blocks. The burst limit works independently.
- The optional `SYNC_THROTTLE_AE` binding records a point for each refusal
  (`burst` or `budget`) and each charge above the daily budget (`over_budget`).
- To check today's usage, query the `usage_stats` row for the user with
  `usage_type = 'sync_pull_kb'` and `usage_date = (now() at time zone 'utc')::date`.
