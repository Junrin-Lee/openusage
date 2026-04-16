(function () {
  var SETTINGS_URL = "https://ollama.com/settings"
  var SESSION_PERIOD_MS = 5 * 60 * 60 * 1000
  var WEEKLY_PERIOD_MS = 7 * 24 * 60 * 60 * 1000

  function trimString(value) {
    if (typeof value !== "string") return null
    var trimmed = value.trim()
    return trimmed ? trimmed : null
  }

  function loadApiKey(ctx) {
    var value = null
    try {
      value = ctx.host.env.get("OLLAMA_API_KEY")
    } catch (e) {
      ctx.host.log.warn("env read failed for OLLAMA_API_KEY: " + String(e))
    }
    return trimString(value)
  }

  function loadSessionCookie(ctx) {
    var value = null
    try {
      value = ctx.host.env.get("OLLAMA_SESSION")
    } catch (e) {
      ctx.host.log.warn("env read failed for OLLAMA_SESSION: " + String(e))
    }
    var cookie = trimString(value)
    if (cookie && cookie.indexOf("__Secure-session=") === 0) {
      cookie = cookie.slice("__Secure-session=".length)
    }
    return cookie
  }

  function fetchSettingsPage(ctx, apiKey, sessionCookie) {
    var resp

    if (apiKey) {
      try {
        resp = ctx.util.request({
          method: "GET",
          url: SETTINGS_URL,
          headers: {
            Authorization: "Bearer " + apiKey,
            Accept: "text/html",
          },
          timeoutMs: 10000,
        })
      } catch (e) {
        ctx.host.log.error("settings request exception (bearer): " + String(e))
        if (!sessionCookie) {
          throw "Settings request failed. Check your connection."
        }
        resp = null
      }

      if (resp) {
        if (resp.status >= 200 && resp.status < 300) {
          return resp.bodyText
        }

        var isAuthLike = ctx.util.isAuthStatus(resp.status) || (resp.status >= 300 && resp.status < 400)
        if (isAuthLike) {
          if (!sessionCookie) {
            throw "API key not accepted for usage page. Set OLLAMA_SESSION cookie instead."
          }
          // auth or redirect — fall through to cookie auth below
        } else {
          // server error (e.g. 500) — report directly, don't fallback
          throw "Settings request failed (HTTP " + String(resp.status) + "). Try again later."
        }
      }
    }

    if (sessionCookie) {
      try {
        resp = ctx.util.request({
          method: "GET",
          url: SETTINGS_URL,
          headers: {
            Cookie: "__Secure-session=" + sessionCookie,
            Accept: "text/html",
          },
          timeoutMs: 10000,
        })
      } catch (e) {
        ctx.host.log.error("settings request exception (cookie): " + String(e))
        throw "Settings request failed. Check your connection."
      }

      if (ctx.util.isAuthStatus(resp.status)) {
        throw "Session cookie expired or invalid. Update your OLLAMA_SESSION."
      }

      if (resp.status < 200 || resp.status >= 300) {
        throw "Settings request failed (HTTP " + String(resp.status) + "). Try again later."
      }

      return resp.bodyText
    }

    throw "No OLLAMA_API_KEY or OLLAMA_SESSION found. Set up your credentials first."
  }

  function parsePlan(ctx, html) {
    var match = html.match(/capitalize[^>]*>([^<]+)<\/span\s*>/)
    if (!match) return null
    var raw = match[1].trim()
    if (!raw) return null
    return ctx.fmt.planLabel(raw) || null
  }

  function parseUsagePercents(html) {
    var percents = []
    var re = /(\d+(?:\.\d+)?)% used/g
    var m
    while ((m = re.exec(html)) !== null) {
      percents.push(Number(m[1]))
    }
    return percents
  }

  function parseResetTimes(html) {
    var times = []
    var re = /data-time="([^"]+)"/g
    var m
    while ((m = re.exec(html)) !== null) {
      times.push(m[1])
    }
    return times
  }

  function probe(ctx) {
    var apiKey = loadApiKey(ctx)
    var sessionCookie = loadSessionCookie(ctx)

    if (!apiKey && !sessionCookie) {
      throw "No OLLAMA_API_KEY or OLLAMA_SESSION found. Set up your credentials first."
    }

    var html = fetchSettingsPage(ctx, apiKey, sessionCookie)
    if (!html || typeof html !== "string") {
      throw "Settings response empty. Try again later."
    }

    var plan = parsePlan(ctx, html)
    var percents = parseUsagePercents(html)
    var resetTimes = parseResetTimes(html)

    if (percents.length < 2) {
      throw "Could not parse usage data. The page format may have changed."
    }

    var sessionUsed = percents[0]
    var weeklyUsed = percents[1]
    var sessionResetsAt = resetTimes.length > 0 ? ctx.util.toIso(resetTimes[0]) : undefined
    var weeklyResetsAt = resetTimes.length > 1 ? ctx.util.toIso(resetTimes[1]) : undefined

    var lines = []

    lines.push(ctx.line.progress({
      label: "Session",
      used: sessionUsed,
      limit: 100,
      format: { kind: "percent" },
      resetsAt: sessionResetsAt,
      periodDurationMs: SESSION_PERIOD_MS,
    }))

    lines.push(ctx.line.progress({
      label: "Weekly",
      used: weeklyUsed,
      limit: 100,
      format: { kind: "percent" },
      resetsAt: weeklyResetsAt,
      periodDurationMs: WEEKLY_PERIOD_MS,
    }))

    var result = { lines: lines }
    if (plan) {
      result.plan = plan
    }
    return result
  }

  globalThis.__openusage_plugin = { id: "ollama", probe: probe }
})()
