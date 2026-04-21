# OpenCode Go

> Prefers the same usage endpoint the web dashboard calls when a session cookie is configured; otherwise falls back to local OpenCode SQLite history.

## Overview

- **Preferred source of truth:** `https://opencode.ai/_server?id=<hash>` (server function backing the dashboard usage page)
- **Fallback source:** `~/.local/share/opencode/opencode.db`
- **Auth discovery:** `~/.local/share/opencode/auth.json`
- **Provider ID:** `opencode-go`
- **Usage scope:** account-truth when remote is configured and reachable; otherwise local observed assistant spend only

## Detection

The plugin enables when any of the following is true:

- `~/.local/share/opencode/auth.json` contains an `opencode-go` entry with a non-empty `key`
- local OpenCode history already contains `opencode-go` assistant messages with numeric `cost`
- both `OPENCODE_USAGE_AUTH_COOKIE` and `OPENCODE_USAGE_WORKSPACE_ID` environment variables are set

If none of those signals exist, the plugin stays hidden.

## Remote Truth (preferred)

Set these environment variables to let the plugin call the same backend the web dashboard uses:

| Variable | Required | Description |
|---|---|---|
| `OPENCODE_USAGE_AUTH_COOKIE` | yes | The `auth` cookie value from `https://opencode.ai` after logging in. Paste either the raw `Fe26.2**...` value or the full `auth=Fe26.2**...` string. |
| `OPENCODE_USAGE_WORKSPACE_ID` | yes | **Your own** workspace id (starts with `wrk_`). Visible in the browser URL while viewing `https://opencode.ai/workspace/<wrk_...>/usage`. Do NOT copy an example id from docs — cookies are tied to a specific workspace; a mismatched id returns an "actor not associated with a workspace" error and falls back to local. |
| `OPENCODE_USAGE_ENDPOINT_ID` | no | Overrides the hardcoded server-function hash if the bundled default stops working after an opencode.ai front-end deploy. |

The cookie is set with roughly a one-year expiry (`@hapi/iron` session), so re-pasting is rare. When the cookie goes stale or the endpoint hash rotates, the UI shows a `Truth: Re-paste OPENCODE_USAGE_AUTH_COOKIE - using local est.` (or similar) badge and silently falls back to the local SQLite estimate below until the cookie is refreshed.

### Endpoint shape

```
GET https://opencode.ai/_server?id=<hash>&args=<url-encoded seroval args>
Cookie: auth=<cookie>
x-server-id: <hash>
x-server-instance: server-fn:11
```

The response is a SolidStart server-function stream that embeds three windows (`rollingUsage` = 5h session, `weeklyUsage` = 7d, `monthlyUsage` = ~30d). Each contains `status`, `resetInSec`, and integer `usagePercent` (0-100) values that drive the three progress bars directly.

## Fallback Data Source (local SQLite)

When remote truth is not configured or is unreachable, OpenUsage reads the local OpenCode SQLite database directly:

```sql
SELECT
  CAST(COALESCE(json_extract(data, '$.time.created'), time_created) AS INTEGER) AS createdMs,
  CAST(json_extract(data, '$.cost') AS REAL) AS cost
FROM message
WHERE json_valid(data)
  AND json_extract(data, '$.providerID') = 'opencode-go'
  AND json_extract(data, '$.role') = 'assistant'
  AND json_type(data, '$.cost') IN ('integer', 'real')
```

Only assistant messages with numeric `cost` count. Missing remote or other-device usage is not estimated.

## Limits

When remote truth is active, the server returns `usagePercent` directly, so limits are not applied client-side.

When falling back to local SQLite, OpenUsage uses the current published OpenCode Go plan limits from the official docs:

- `5h`: `$12`
- `Weekly`: `$30`
- `Monthly`: `$60`

Local bars show observed local spend as a percentage of those fixed limits and clamp at `100%`.

## Window Rules

**Remote truth** returns authoritative `resetInSec` per window; reset timestamps are computed as `now + resetInSec*1000`.

**Local fallback** uses these heuristics (inherent to client-side-only aggregation):

- `5h`: rolling last 5 hours from now
- `Weekly`: UTC Monday `00:00` through the next UTC Monday `00:00`
- `Monthly`: inferred subscription-style monthly window using the earliest local OpenCode Go usage timestamp as the anchor

In local fallback, monthly usage is inferred from local history rather than the server. OpenUsage reuses the earliest observed local OpenCode Go usage timestamp as the monthly anchor. If no local history exists yet, it falls back to UTC calendar month boundaries until the first Go usage is recorded.

## Failure Behavior

- **Remote path configured but fails** (cookie expired, endpoint hash rotated, network error, parse failure): the UI prepends an amber `Truth: ...` badge explaining the reason and falls back to the local SQLite estimate for that cycle.
- **Remote path not configured, local history available**: local progress bars are shown as-is (no badge).
- **Remote path not configured, SQLite unreadable / malformed** but auth or prior history already indicates OpenCode Go is in use: provider stays visible with a grey `Status: No usage data` badge instead of failing hard.

## Future Compatibility

The public provider identity stays `opencode-go`. If OpenCode later exposes a first-class account-truth usage API authenticated by API key, OpenUsage can swap the backend without changing the provider ID or UI contract.
