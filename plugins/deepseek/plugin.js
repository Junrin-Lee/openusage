(function () {
  var BALANCE_URL = "https://api.deepseek.com/user/balance"

  function readString(value) {
    if (typeof value !== "string") return null
    var trimmed = value.trim()
    return trimmed ? trimmed : null
  }

  function readNumber(value) {
    if (typeof value === "number") return Number.isFinite(value) ? value : null
    if (typeof value !== "string") return null
    var trimmed = value.trim()
    if (!trimmed) return null
    var n = Number(trimmed)
    return Number.isFinite(n) ? n : null
  }

  function loadApiKey(ctx) {
    var value = null
    try {
      value = ctx.host.env.get("DEEPSEEK_API_KEY")
    } catch (e) {
      ctx.host.log.warn("env read failed for DEEPSEEK_API_KEY: " + String(e))
    }
    return readString(value)
  }

  function fetchBalance(ctx, apiKey) {
    var resp
    try {
      resp = ctx.util.request({
        method: "GET",
        url: BALANCE_URL,
        headers: {
          Authorization: "Bearer " + apiKey,
          Accept: "application/json",
        },
        timeoutMs: 10000,
      })
    } catch (e) {
      ctx.host.log.error("balance request exception: " + String(e))
      throw "Balance request failed. Check your connection."
    }

    if (ctx.util.isAuthStatus(resp.status)) {
      throw "API key invalid. Check your DeepSeek API key."
    }

    if (resp.status < 200 || resp.status >= 300) {
      throw "Balance request failed (HTTP " + String(resp.status) + "). Try again later."
    }

    var data = ctx.util.tryParseJson(resp.bodyText)
    if (!data || typeof data !== "object") {
      throw "Balance response invalid. Try again later."
    }

    return data
  }

  function pickBalanceInfo(balanceInfos) {
    if (!Array.isArray(balanceInfos) || balanceInfos.length === 0) return null

    for (var i = 0; i < balanceInfos.length; i += 1) {
      if (balanceInfos[i].currency === "USD") return balanceInfos[i]
    }
    for (var i = 0; i < balanceInfos.length; i += 1) {
      if (balanceInfos[i].currency === "CNY") return balanceInfos[i]
    }
    return balanceInfos[0]
  }

  function probe(ctx) {
    var apiKey = loadApiKey(ctx)
    if (!apiKey) {
      throw "No DEEPSEEK_API_KEY found. Set up your API key first."
    }

    var data = fetchBalance(ctx, apiKey)
    var lines = []

    var balanceInfo = pickBalanceInfo(data.balance_infos)

    if (balanceInfo) {
      var totalBalance = readNumber(balanceInfo.total_balance)
      var toppedUp = readNumber(balanceInfo.topped_up_balance)
      var granted = readNumber(balanceInfo.granted_balance)
      var currency = readString(balanceInfo.currency) || "USD"
      var currencySymbol = currency === "CNY" ? "\u00a5" : "$"

      if (totalBalance !== null && totalBalance >= 0) {
        lines.push(ctx.line.text({
          label: "Balance",
          value: currencySymbol + totalBalance.toFixed(2),
        }))

        if (toppedUp !== null && toppedUp > 0) {
          lines.push(ctx.line.text({
            label: "Topped up",
            value: currencySymbol + toppedUp.toFixed(2),
          }))
        }

        if (granted !== null && granted > 0) {
          lines.push(ctx.line.text({
            label: "Granted",
            value: currencySymbol + granted.toFixed(2),
          }))
        }
      }
    }

    var isAvailable = data.is_available
    if (isAvailable === true) {
      lines.push(ctx.line.badge({ label: "Status", text: "Active", color: "#22c55e" }))
    } else if (isAvailable === false) {
      lines.push(ctx.line.badge({ label: "Status", text: "Insufficient balance", color: "#ef4444" }))
    }

    if (lines.length === 0) {
      lines.push(ctx.line.badge({ label: "Status", text: "No usage data", color: "#a3a3a3" }))
    }

    return { plan: "Pay-per-use", lines: lines }
  }

  globalThis.__openusage_plugin = { id: "deepseek", probe: probe }
})()
