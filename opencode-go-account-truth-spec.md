# opencode-go Account Truth: Response Schema + Solutions

Status: 2026-04-17, verified via live probing with user's browser cookie.
Scope: spec only — no implementation.

## 1. Why this document

Local SQLite aggregation (`~/.local/share/opencode/opencode.db`) is off by ~70x vs the account page. The gap is inherent (multi-device, streaming-in-flight messages, missing cost records). The only way to hit "every fetch correct" is to call the same backend the web dashboard calls. This spec documents that backend endpoint well enough for a later implementation to be mechanical.

## 2. Endpoint

```
GET https://opencode.ai/_server?id=<HASH>&args=<URL_ENCODED_JSON>
```

**Method matters.** An empirical matrix test (2026-04-18, user's cookie + workspace) showed:

| Method | Result |
|---|---|
| GET  | ✅ 200 + real `rollingUsage` / `weeklyUsage` / `monthlyUsage` body |
| POST | ❌ 200 + seroval `Error("actor of type 'account' is not associated with a workspace")` |

POST is treated as a server action requiring a workspace-member actor binding; the browser cookie only carries an account-level actor. GET is treated as a read-style query and accepts the account actor, matching how the web dashboard actually invokes this RPC. **Send no body; all args go in the query string.**

- `HASH` (current): `c7389bd0e731f80f49593e5ee53835475f4e28594dd6bd83eb229bab753498cd`
- `args` shape (seroval-encoded):
  ```json
  { "t": { "t": 9, "i": 0, "l": 1, "a": [ { "t": 1, "s": "<WORKSPACE_ID>" } ], "o": 0 }, "f": 31, "m": [] }
  ```
- `WORKSPACE_ID` example: `wrk_XXXXXXXXXXXXXXXXXXXXXXXXXX`

Seroval envelope legend (decoded from opencode.ai SPA bundle):
- `t:9` = array node, `a` = items, `l` = length, `i` = ref id, `o` = flags
- `t:1` = string literal, `s` = value
- top-level `f:31` = function id, `m:[]` = no mutations

Hash is chunk-split and loaded lazily by the `/workspace/<wid>/usage` route. It was not found in any of 25 top-level bundle chunks — it lives in a deeper chunk. Do NOT rely on hash scraping without extracting and grepping all lazy-loaded chunks at startup.

## 3. Required headers

| Header | Required | Value |
|---|---|---|
| `Cookie` | yes | Must contain `auth=Fe26.2**...` from opencode.ai login |
| `accept` | yes | `*/*` |
| `x-server-id` | yes | Must equal `HASH` |
| `x-server-instance` | yes | `server-fn:11` (observed; tied to function index) |

No body. Do NOT send `content-type: text/plain` — that header is a POST-body hint and is ignored on GET. All args go in the query string.

## 4. Response format (SolidStart streaming)

Content-Type: `text/javascript;charset=utf-8`. Self-evaluating JS stream. Each frame is prefixed by a 10-char uppercase hex byte-length. Frames concatenate into one JS expression populating `self.$R["server-fn:11"]` via back-references.

### 4.1 Live captured body (user's account, 2026-04-17)

```
;0x00000128;((self.$R=self.$R||{})["server-fn:11"]=[],($R=>$R[0]={mine:!0,useBalance:!1,rollingUsage:$R[1]={status:"ok",resetInSec:15522,usagePercent:0},weeklyUsage:$R[2]={status:"ok",resetInSec:212775,usagePercent:15},monthlyUsage:$R[3]={status:"ok",resetInSec:2230308,usagePercent:7}})($R["server-fn:11"]))
```

### 4.2 Decoded logical object

```jsonc
{
  "mine": true,                // boolean — is this the authenticated user's own workspace?
  "useBalance": false,         // boolean — observed false for Go plan (likely: top-up/credit flag)
  "rollingUsage": {            // 5-hour session window
    "status": "ok",            // "ok" | (fallback: "locked", "limited"?)
    "resetInSec": 15522,       // seconds until this window unlocks
    "usagePercent": 0          // 0-100 integer, server-clamped
  },
  "weeklyUsage":  { "status": "ok", "resetInSec": 212775,  "usagePercent": 15 },
  "monthlyUsage": { "status": "ok", "resetInSec": 2230308, "usagePercent": 7 }
}
```

### 4.3 Field notes

- `usagePercent` is an INTEGER 0-100, already clamped server-side.
- `resetInSec` is seconds remaining in the CURRENT window (not total window duration). On repeat calls ~seconds later, values decrease by the elapsed wall-clock delta — this is the stability/freshness proof.
- No raw dollar or token values. If UI wants "`$` used / `$` limit", multiply `usagePercent/100 * limit` with the hardcoded Go caps ($12 / $30 / $60).
- `mine` true is a sanity check; flag UI when false.
- `useBalance:true` (not observed on Go) likely = account running on top-up credits.

## 5. Parse strategy

Do NOT eval the body. Regex extraction instead:

```js
function parseUsageResponse(body) {
  const re = /(rollingUsage|weeklyUsage|monthlyUsage):\$R\[\d+\]=\{status:"([^"]+)",resetInSec:(\d+),usagePercent:(\d+)\}/g;
  const out = {
    mine: /mine:!0/.test(body),
    useBalance: /useBalance:!0/.test(body),
  };
  for (const [, key, status, sec, pct] of body.matchAll(re)) {
    out[key] = { status, resetInSec: Number(sec), usagePercent: Number(pct) };
  }
  return out;
}
```

Handles arbitrary `$R[N]` indices, frame length prefix, leading `;`. After parsing, require all three windows present with numeric `resetInSec` and `usagePercent`. Otherwise fall back to local SQLite.

## 6. Mapping to current UI

| UI row | Current source (SQLite) | New source (server-fn) |
|---|---|---|
| Session | sum(cost) last 5h / $12 | `rollingUsage.usagePercent` |
| Weekly  | sum(cost) this UTC week / $30 | `weeklyUsage.usagePercent` |
| Monthly | sum(cost) anchored month / $60 | `monthlyUsage.usagePercent` |

`resetsAt` becomes `new Date(Date.now() + resetInSec*1000).toISOString()`. `periodDurationMs` stays as today (5h / 7d / ~30d) for visual progression.

## 7. Authentication failure modes (observed)

| Condition | Response |
|---|---|
| No Cookie header | HTTP 302 -> `/login` |
| Cookie expired (@hapi/iron ttl) | HTTP 302 -> `/login` |
| Cookie valid, wrong `x-server-id` | HTTP 500, `{"status":500,"unhandled":true,"message":"HTTPError"}` |
| Cookie valid, malformed `args` | HTTP 500 same body |
| Cookie valid, correct id+args | HTTP 200 stream |

No 401 on this route. 302 is the unauth signal.

## 8. What NOT to do

- Do NOT try `console.opencode.ai/api/usage/summary` with the opencode.ai cookie. Separate session system; 401 in probing.
- Do NOT eval the response as JS. Regex parse.
- Do NOT hardcode `$R[1..3]` indices. seroval can renumber.
- Do NOT assume `server-fn:11` is stable across deploys.
- Do NOT hit this from the plugin sandbox without a network egress capability. Current openusage plugins only use `ctx.host.fs` / `ctx.host.sqlite`.

## 9. Solutions

### Solution A: Manual cookie config (minimal, ships this week)

User pastes `auth=Fe26.2**...` into settings once. Plugin stores it in platform keychain. Refresh every 5 min. On 302, surface "re-paste cookie" banner.

- Pros: zero extra infra; correct data every call while cookie alive.
- Cons: @hapi/iron default ttl ~7-30d, monthly nag banner.
- Risk: one opencode.ai deploy rotates the hash and breaks us unless combined with C.

### Solution B: Embedded webview OAuth

Tauri opens WKWebView, user logs in, we harvest cookie from webview cookie store into keychain. Same runtime as A after that.

- Pros: no manual paste; cookie refresh is a button click.
- Cons: webview + cookie-extraction ~300 LOC; mobile/Linux parity; re-login UX still needed at ttl.

### Solution C: Dynamic hash discovery (hardening, additive)

On 500/HTTPError: fetch `https://opencode.ai/workspace/<wid>/usage` HTML, collect `<script src=/_build/...>` URLs, download each and grep for the 64-char hex id near `fetch("/_server?id="` or the server-fn wrapper pattern. Cache new hash, retry.

- Pros: survives front-end deploys.
- Cons: ~100 LOC; one-time perf hit at rotation; needs asset fetch permission.

### Solution D (fallback, always): Local SQLite

Keep current plugin logic as `truth:"local"` mode. Switch to it when: no cookie configured, or 302 / schema-mismatch for 3 consecutive calls. Surface a subtle "local estimate" badge.

## 10. Open questions

- Actual ttl on opencode.ai `auth` cookie — observe empirically over a long run.
- Is `server-fn:11` stable across deploys? Needs second-hash-and-instance discovery path if not.
- Does `status` ever take values other than `"ok"`? Log non-ok during rollout.
- Does `useBalance:true` change response shape? Capture on a different account.

## 11. Known-good reproduction

```bash
COOKIE='auth=Fe26.2**...REDACTED...'
HASH='c7389bd0e731f80f49593e5ee53835475f4e28594dd6bd83eb229bab753498cd'
WID='wrk_XXXXXXXXXXXXXXXXXXXXXXXXXX'
ARGS_JSON='{"t":{"t":9,"i":0,"l":1,"a":[{"t":1,"s":"'"$WID"'"}],"o":0},"f":31,"m":[]}'
ARGS=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$ARGS_JSON")

curl -sS "https://opencode.ai/_server?id=$HASH&args=$ARGS" \
  -H "Cookie: $COOKIE" \
  -H "accept: */*" \
  -H "x-server-id: $HASH" \
  -H "x-server-instance: server-fn:11"
```

Expected: streaming body with `rollingUsage`, `weeklyUsage`, `monthlyUsage` blocks. 302 = dead cookie. 500 = wrong `HASH` or `ARGS`. Using `-X POST` with the same headers/cookie returns a seroval `Error("actor ... not associated with a workspace")` instead — see §2.

## 12. Handoff checklist

- [ ] Add `ctx.host.http` (or similar) capability to the plugin runtime — confirm fetch works in sandbox.
- [ ] Store cookie in keychain via Tauri secure-store.
- [ ] Settings UI: "Paste opencode.ai cookie" (A) or "Connect account" webview (B).
- [ ] Plugin loop: fetch every 5 min, parse via regex in §5, map via §6, respect §7.
- [ ] Fall back to existing SQLite on persistent failure (D).
- [ ] Smoke test: repeat call in 60s should show `resetInSec` decrease by ~60.
- [ ] Do NOT touch `docs/providers/opencode-go.md` source-of-truth line until switch ships.
