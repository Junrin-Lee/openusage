# Ollama

Tracks [Ollama](https://ollama.com) Cloud usage limits (session and weekly).

## Overview

- **Protocol:** HTTPS (HTML scraping)
- **Endpoint:** `GET https://ollama.com/settings`
- **Auth:** API key via `OLLAMA_API_KEY` or session cookie via `OLLAMA_SESSION`
- **Pricing model:** subscription (Free / Pro $20/mo / Max $100/mo)
- **Limits:** session (resets every 5 hours) and weekly (resets every 7 days)

## Setup

Ollama Cloud does not yet provide a JSON API for usage data ([ollama/ollama#12532](https://github.com/ollama/ollama/issues/12532)). The plugin scrapes the settings page HTML to extract usage percentages.

### Option 1: API Key (recommended)

1. Create an API key from [Ollama Keys](https://ollama.com/settings/keys)
2. Set `OLLAMA_API_KEY`

OpenUsage is a GUI app. A one-off `export ...` in a terminal session will not be visible when you launch OpenUsage from
Spotlight/Launchpad. Persist it, then restart OpenUsage.

zsh (`~/.zshrc`):

```bash
export OLLAMA_API_KEY="your-api-key"
```

fish (universal var):

```fish
set -Ux OLLAMA_API_KEY "your-api-key"
```

> **Note:** If the API key is not accepted for the settings page (returns 401/403), use Option 2 instead.

### Option 2: Session Cookie (fallback)

If Bearer auth does not work for the settings page, you can provide the browser session cookie directly.

#### How to get the cookie

**Chrome / Edge:**

1. Sign in to [ollama.com](https://ollama.com)
2. Open DevTools (`F12` or `Cmd+Option+I`)
3. Go to **Application** tab > **Cookies** > `https://ollama.com`
4. Find `__Secure-session`, double-click the **Value** column and copy
5. Set `OLLAMA_SESSION` to the copied value

**Safari:**

1. Enable the Develop menu: Safari > Settings > Advanced > check "Show features for web developers"
2. Sign in to ollama.com
3. Develop > Show Web Inspector > Storage > Cookies
4. Copy the value of `__Secure-session`

**Firefox:**

1. Sign in to ollama.com
2. Open DevTools (`F12`) > Storage > Cookies > `https://ollama.com`
3. Copy the value of `__Secure-session`

Then set the environment variable:

zsh (`~/.zshrc`):

```bash
export OLLAMA_SESSION="paste-cookie-value-here"
```

fish (universal var):

```fish
set -Ux OLLAMA_SESSION "paste-cookie-value-here"
```

> **Important:** Session cookies expire. You will need to update `OLLAMA_SESSION` periodically when it stops working.
>
> **Tip:** You can paste the full `__Secure-session=<value>` string — the plugin strips the prefix automatically.

### Enable the plugin

Enable the Ollama plugin in OpenUsage settings.

## Authentication

The plugin tries authentication in this order:

1. `OLLAMA_API_KEY` as `Authorization: Bearer <key>` header
2. If Bearer returns 401/403 or a 3xx redirect (e.g. 303), and `OLLAMA_SESSION` is set, retries with `Cookie: __Secure-session=<value>`
3. If only `OLLAMA_SESSION` is set, uses cookie auth directly
4. Server errors (e.g. 500) are reported directly and do not trigger cookie fallback

## Endpoint

### GET /settings

Returns a server-rendered HTML page containing cloud usage data.

#### Headers

| Header | When | Value |
|--------|------|-------|
| Authorization | API key auth | `Bearer <api_key>` |
| Cookie | Cookie auth | `__Secure-session=<value>` |
| Accept | always | `text/html` |

#### Response

HTML page containing usage data in this structure:

```html
<span class="...capitalize">free</span>

<span class="text-sm">Session usage</span>
<span class="text-sm">6.7% used</span>
<div class="...local-time" data-time="2026-04-16T19:00:00Z">Resets in 3 hours</div>

<span class="text-sm">Weekly usage</span>
<span class="text-sm">17.3% used</span>
<div class="...local-time" data-time="2026-04-20T00:00:00Z">Resets in 3 days</div>
```

Extracted fields:

- Plan tier from `capitalize` span text (`free`, `pro`, `max`)
- Usage percentages from `N% used` pattern
- Reset timestamps from `data-time` attributes (ISO 8601)

## Displayed Lines

| Line | Scope | Description |
|------|-------|-------------|
| Session | overview | 5-hour rolling window usage percentage with reset countdown |
| Weekly | overview | 7-day rolling window usage percentage with reset countdown |

Plan tier is displayed as a label badge (e.g., "Free", "Pro", "Max").

## Notes

- Ollama Cloud does not provide a JSON usage API. This plugin scrapes the HTML settings page.
- The HTML structure may change without notice, which could break parsing.
- When Ollama publishes an official usage API, this plugin should migrate to it.

## Errors

| Condition | Message |
|-----------|---------|
| No credentials | `No OLLAMA_API_KEY or OLLAMA_SESSION found. Set up your credentials first.` |
| API key rejected, no cookie | `API key not accepted for usage page. Set OLLAMA_SESSION cookie instead.` |
| Cookie expired | `Session cookie expired or invalid. Update your OLLAMA_SESSION.` |
| HTTP error | `Settings request failed (HTTP {status}). Try again later.` |
| Network error | `Settings request failed. Check your connection.` |
| Parse failure | `Could not parse usage data. The page format may have changed.` |
