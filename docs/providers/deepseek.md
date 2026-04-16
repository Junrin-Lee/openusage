# DeepSeek

Tracks [DeepSeek](https://deepseek.com) API account balance.

## Overview

- **Protocol:** HTTPS (JSON)
- **Endpoint:** `GET https://api.deepseek.com/user/balance`
- **Auth:** API key via environment variable (`DEEPSEEK_API_KEY`)
- **Pricing model:** pay-per-token (no subscription tiers)
- **Currencies:** USD and CNY supported

## Setup

1. Create an API key from the [DeepSeek Platform](https://platform.deepseek.com/api_keys)
2. Set `DEEPSEEK_API_KEY`

OpenUsage is a GUI app. A one-off `export ...` in a terminal session will not be visible when you launch OpenUsage from
Spotlight/Launchpad. Persist it, then restart OpenUsage.

zsh (`~/.zshrc`):

```bash
export DEEPSEEK_API_KEY="sk-your-api-key"
```

fish (universal var):

```fish
set -Ux DEEPSEEK_API_KEY "sk-your-api-key"
```

3. Enable the DeepSeek plugin in OpenUsage settings

## Endpoint

### GET /user/balance

Returns the current account balance and availability status.

#### Headers

| Header | Required | Value |
|--------|----------|-------|
| Authorization | yes | `Bearer <api_key>` |
| Accept | yes | `application/json` |

#### Response

```json
{
  "is_available": true,
  "balance_infos": [
    {
      "currency": "CNY",
      "total_balance": "18.00",
      "granted_balance": "8.00",
      "topped_up_balance": "10.00"
    }
  ]
}
```

Used fields:

- `is_available` — whether the account has sufficient balance for API calls
- `balance_infos` — array of balance entries per currency
- `currency` — `"USD"` or `"CNY"`
- `total_balance` — current available balance (string)
- `topped_up_balance` — current topped-up balance (string)
- `granted_balance` — current granted/bonus balance (string)

When multiple currencies are present, the plugin prefers USD over CNY.

## Displayed Lines

| Line | Scope | Description |
|------|-------|-------------|
| Balance | overview | Current total balance with currency symbol (`$` or `¥`) |
| Status | overview | `Active` (green) or `Insufficient balance` (red) based on `is_available` |
| Topped up | detail | Topped-up balance portion (shown only when > 0) |
| Granted | detail | Granted/bonus balance portion (shown only when > 0) |

## Notes

- DeepSeek is pay-per-token with no subscription tiers, so no plan label is displayed.
- The balance API returns current remaining balances, not historical totals or usage counts.
- The plugin uses `¥` for CNY and `$` for USD.

## Errors

| Condition | Message |
|-----------|---------|
| No API key | `No DEEPSEEK_API_KEY found. Set up your API key first.` |
| 401/403 | `API key invalid. Check your DeepSeek API key.` |
| HTTP error | `Balance request failed (HTTP {status}). Try again later.` |
| Network error | `Balance request failed. Check your connection.` |
| Invalid JSON | `Balance response invalid. Try again later.` |
