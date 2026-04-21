(function () {
  const PROVIDER_ID = "opencode-go";
  const AUTH_PATH = "~/.local/share/opencode/auth.json";
  const DB_PATH = "~/.local/share/opencode/opencode.db";
  const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const MONTHLY_DISPLAY_MS = 30 * 24 * 60 * 60 * 1000;
  const LIMITS = {
    session: 12,
    weekly: 30,
    monthly: 60,
  };

  const REMOTE_URL = "https://opencode.ai/_server";
  const REMOTE_HASH_DEFAULT =
    "c7389bd0e731f80f49593e5ee53835475f4e28594dd6bd83eb229bab753498cd";
  const REMOTE_INSTANCE = "server-fn:11";
  const REMOTE_USAGE_RE =
    /(rollingUsage|weeklyUsage|monthlyUsage):\$R\[\d+\]=\{status:"([^"]+)",resetInSec:(\d+),usagePercent:(\d+)\}/g;

  const HISTORY_EXISTS_SQL = `
    SELECT 1 AS present
    FROM message
    WHERE json_valid(data)
      AND json_extract(data, '$.providerID') = 'opencode-go'
      AND json_extract(data, '$.role') = 'assistant'
      AND json_type(data, '$.cost') IN ('integer', 'real')
    LIMIT 1
  `;

  const HISTORY_ROWS_SQL = `
    SELECT
      CAST(COALESCE(json_extract(data, '$.time.created'), time_created) AS INTEGER) AS createdMs,
      CAST(json_extract(data, '$.cost') AS REAL) AS cost
    FROM message
    WHERE json_valid(data)
      AND json_extract(data, '$.providerID') = 'opencode-go'
      AND json_extract(data, '$.role') = 'assistant'
      AND json_type(data, '$.cost') IN ('integer', 'real')
  `;

  function readNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function readNowMs() {
    return Date.now();
  }

  function clampPercent(used, limit) {
    if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0)
      return 0;
    const percent = (used / limit) * 100;
    if (!Number.isFinite(percent)) return 0;
    return Math.round(Math.max(0, Math.min(100, percent)) * 10) / 10;
  }

  function toIso(ms) {
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString();
  }

  function startOfUtcWeek(nowMs) {
    const date = new Date(nowMs);
    const offset = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - offset);
    date.setUTCHours(0, 0, 0, 0);
    return date.getTime();
  }

  function startOfUtcMonth(nowMs) {
    const date = new Date(nowMs);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0, 0);
  }

  function startOfNextUtcMonth(nowMs) {
    const date = new Date(nowMs);
    return Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      1,
      0,
      0,
      0,
      0,
    );
  }

  function shiftMonth(year, month, delta) {
    const total = year * 12 + month + delta;
    return [Math.floor(total / 12), ((total % 12) + 12) % 12];
  }

  function anchorMonth(year, month, anchorDate) {
    const maxDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return Date.UTC(
      year,
      month,
      Math.min(anchorDate.getUTCDate(), maxDay),
      anchorDate.getUTCHours(),
      anchorDate.getUTCMinutes(),
      anchorDate.getUTCSeconds(),
      anchorDate.getUTCMilliseconds(),
    );
  }

  function anchoredMonthBounds(nowMs, anchorMs) {
    if (!Number.isFinite(anchorMs)) {
      const startMs = startOfUtcMonth(nowMs);
      return { startMs, endMs: startOfNextUtcMonth(nowMs) };
    }

    const nowDate = new Date(nowMs);
    const anchorDate = new Date(anchorMs);
    let year = nowDate.getUTCFullYear();
    let month = nowDate.getUTCMonth();
    let startMs = anchorMonth(year, month, anchorDate);

    if (startMs > nowMs) {
      const previous = shiftMonth(year, month, -1);
      year = previous[0];
      month = previous[1];
      startMs = anchorMonth(year, month, anchorDate);
    }

    const next = shiftMonth(year, month, 1);
    return {
      startMs,
      endMs: anchorMonth(next[0], next[1], anchorDate),
    };
  }

  function sumRange(rows, startMs, endMs) {
    let total = 0;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.createdMs < startMs || row.createdMs >= endMs) continue;
      total += row.cost;
    }
    return Math.round(total * 10000) / 10000;
  }

  function nextRollingReset(rows, nowMs) {
    const startMs = nowMs - FIVE_HOURS_MS;
    let oldest = null;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.createdMs < startMs || row.createdMs >= nowMs) continue;
      if (oldest === null || row.createdMs < oldest) oldest = row.createdMs;
    }
    return toIso((oldest === null ? nowMs : oldest) + FIVE_HOURS_MS);
  }

  function queryRows(ctx, sql) {
    try {
      const raw = ctx.host.sqlite.query(DB_PATH, sql);
      const rows = Array.isArray(raw) ? raw : ctx.util.tryParseJson(raw);
      if (!Array.isArray(rows)) {
        ctx.host.log.warn("sqlite query returned non-array result");
        return { ok: false, rows: [] };
      }
      return { ok: true, rows };
    } catch (e) {
      ctx.host.log.warn("sqlite query failed: " + String(e));
      return { ok: false, rows: [] };
    }
  }

  function loadAuthKey(ctx) {
    if (!ctx.host.fs.exists(AUTH_PATH)) return null;

    try {
      const text = ctx.host.fs.readText(AUTH_PATH);
      const parsed = ctx.util.tryParseJson(text);
      if (!parsed || typeof parsed !== "object") {
        ctx.host.log.warn("opencode auth file is not valid json");
        return null;
      }
      const entry = parsed[PROVIDER_ID];
      if (!entry || typeof entry !== "object") return null;
      const key = typeof entry.key === "string" ? entry.key.trim() : "";
      return key || null;
    } catch (e) {
      ctx.host.log.warn("opencode auth read failed: " + String(e));
      return null;
    }
  }

  function hasHistory(ctx) {
    const result = queryRows(ctx, HISTORY_EXISTS_SQL);
    if (!result.ok) return { ok: false, present: false };
    return { ok: true, present: result.rows.length > 0 };
  }

  function loadHistory(ctx) {
    const result = queryRows(ctx, HISTORY_ROWS_SQL);
    if (!result.ok) return result;

    const rows = [];
    for (let i = 0; i < result.rows.length; i += 1) {
      const row = result.rows[i];
      if (!row || typeof row !== "object") continue;
      const createdMs = readNumber(row.createdMs);
      const cost = readNumber(row.cost);
      if (createdMs === null || createdMs <= 0) continue;
      if (cost === null || cost < 0) continue;
      rows.push({ createdMs, cost });
    }

    return { ok: true, rows };
  }

  function buildProgressLines(ctx, rows, nowMs) {
    const sessionStartMs = nowMs - FIVE_HOURS_MS;
    const weeklyStartMs = startOfUtcWeek(nowMs);
    const weeklyEndMs = weeklyStartMs + WEEK_MS;
    let earliestMs = null;
    for (let i = 0; i < rows.length; i += 1) {
      const createdMs = rows[i].createdMs;
      if (!Number.isFinite(createdMs)) continue;
      if (earliestMs === null || createdMs < earliestMs) earliestMs = createdMs;
    }
    const monthBounds = anchoredMonthBounds(nowMs, earliestMs);
    const monthlyStartMs = monthBounds.startMs;
    const monthlyEndMs = monthBounds.endMs;

    const sessionCost = sumRange(rows, sessionStartMs, nowMs);
    const weeklyCost = sumRange(rows, weeklyStartMs, weeklyEndMs);
    const monthlyCost = sumRange(rows, monthlyStartMs, monthlyEndMs);

    return [
      ctx.line.progress({
        label: "Session",
        used: clampPercent(sessionCost, LIMITS.session),
        limit: 100,
        format: { kind: "percent" },
        resetsAt: nextRollingReset(rows, nowMs),
        periodDurationMs: FIVE_HOURS_MS,
      }),
      ctx.line.progress({
        label: "Weekly",
        used: clampPercent(weeklyCost, LIMITS.weekly),
        limit: 100,
        format: { kind: "percent" },
        resetsAt: toIso(weeklyEndMs),
        periodDurationMs: WEEK_MS,
      }),
      ctx.line.progress({
        label: "Monthly",
        used: clampPercent(monthlyCost, LIMITS.monthly),
        limit: 100,
        format: { kind: "percent" },
        resetsAt: toIso(monthlyEndMs),
        periodDurationMs: monthlyEndMs - monthlyStartMs,
      }),
    ];
  }

  function buildSoftEmptyLines(ctx) {
    return [
      ctx.line.badge({
        label: "Status",
        text: "No usage data",
        color: "#a3a3a3",
      }),
    ];
  }

  function loadEnvString(ctx, name) {
    try {
      const value = ctx.host.env.get(name);
      if (typeof value !== "string") return null;
      const trimmed = value.trim();
      return trimmed ? trimmed : null;
    } catch (e) {
      ctx.host.log.warn("env read failed for " + name + ": " + String(e));
      return null;
    }
  }

  function loadRemoteConfig(ctx) {
    // OPENCODE_USAGE_* prefix (not bare OPENCODE_*) — bare names collide with
    // the opencode CLI's own config env scan and can break its startup.
    let cookie = loadEnvString(ctx, "OPENCODE_USAGE_AUTH_COOKIE");
    if (!cookie) return null;
    if (cookie.indexOf("auth=") === 0) cookie = cookie.slice(5).trim();
    if (!cookie) return null;

    const wid = loadEnvString(ctx, "OPENCODE_USAGE_WORKSPACE_ID");
    if (!wid) return null;

    const hashOverride = loadEnvString(ctx, "OPENCODE_USAGE_ENDPOINT_ID");
    return {
      cookie: cookie,
      wid: wid,
      hash: hashOverride || REMOTE_HASH_DEFAULT,
    };
  }

  function buildUsageUrl(hash, wid) {
    const args = JSON.stringify({
      t: { t: 9, i: 0, l: 1, a: [{ t: 1, s: wid }], o: 0 },
      f: 31,
      m: [],
    });
    return (
      REMOTE_URL +
      "?id=" +
      encodeURIComponent(hash) +
      "&args=" +
      encodeURIComponent(args)
    );
  }

  function parseUsageBody(body) {
    if (typeof body !== "string" || !body) return null;
    REMOTE_USAGE_RE.lastIndex = 0;
    const out = {};
    let m;
    while ((m = REMOTE_USAGE_RE.exec(body)) !== null) {
      const resetInSec = Number(m[3]);
      const usagePercent = Number(m[4]);
      if (!Number.isFinite(resetInSec) || !Number.isFinite(usagePercent))
        continue;
      out[m[1]] = { status: m[2], resetInSec: resetInSec, usagePercent: usagePercent };
    }
    if (!out.rollingUsage || !out.weeklyUsage || !out.monthlyUsage) return null;
    return out;
  }

  function fetchRemoteUsage(ctx, config) {
    let resp;
    try {
      resp = ctx.util.request({
        method: "GET",
        url: buildUsageUrl(config.hash, config.wid),
        headers: {
          Cookie: "auth=" + config.cookie,
          Accept: "*/*",
          "x-server-id": config.hash,
          "x-server-instance": REMOTE_INSTANCE,
        },
        timeoutMs: 10000,
      });
    } catch (e) {
      ctx.host.log.warn("opencode-go remote request exception: " + String(e));
      return { ok: false, reason: "network" };
    }

    if (!resp || typeof resp.status !== "number") {
      return { ok: false, reason: "network" };
    }
    if (resp.status === 302 || resp.status === 303) {
      return { ok: false, reason: "cookie" };
    }
    if (ctx.util.isAuthStatus(resp.status)) {
      return { ok: false, reason: "cookie" };
    }
    if (resp.status < 200 || resp.status >= 300) {
      return { ok: false, reason: "http" };
    }

    const parsed = parseUsageBody(resp.bodyText);
    if (!parsed) {
      const body = typeof resp.bodyText === "string" ? resp.bodyText : "";
      if (/not associated with a workspace/i.test(body)) {
        return { ok: false, reason: "workspace" };
      }
      return { ok: false, reason: "parse" };
    }
    return { ok: true, data: parsed };
  }

  function clampPercentInt(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
  }

  function buildRemoteLines(ctx, data, nowMs) {
    function toLine(label, key, periodMs) {
      const d = data[key];
      return ctx.line.progress({
        label: label,
        used: clampPercentInt(d.usagePercent),
        limit: 100,
        format: { kind: "percent" },
        resetsAt: toIso(nowMs + d.resetInSec * 1000),
        periodDurationMs: periodMs,
      });
    }
    return [
      toLine("Session", "rollingUsage", FIVE_HOURS_MS),
      toLine("Weekly", "weeklyUsage", WEEK_MS),
      toLine("Monthly", "monthlyUsage", MONTHLY_DISPLAY_MS),
    ];
  }

  function remoteWarningBadge(ctx, reason) {
    const text =
      reason === "cookie"
        ? "Re-paste OPENCODE_USAGE_AUTH_COOKIE - using local est."
        : reason === "workspace"
          ? "Fix OPENCODE_USAGE_WORKSPACE_ID - using local est."
          : reason === "parse"
          ? "Remote schema changed - using local est."
          : reason === "network"
            ? "Remote unreachable - using local est."
            : "Remote unavailable - using local est.";
    return ctx.line.badge({ label: "Truth", text: text, color: "#f59e0b" });
  }

  function buildLocalLines(ctx, history, nowMs) {
    if (history.ok) {
      const rowsResult = loadHistory(ctx);
      if (rowsResult.ok) {
        return buildProgressLines(ctx, rowsResult.rows, nowMs);
      }
    }
    return buildSoftEmptyLines(ctx);
  }

  function probe(ctx) {
    const authKey = loadAuthKey(ctx);
    const history = hasHistory(ctx);
    const remoteConfig = loadRemoteConfig(ctx);
    const detected =
      !!authKey || (history.ok && history.present) || !!remoteConfig;

    if (!detected) {
      throw "OpenCode Go not detected. Log in with OpenCode Go or use it locally first.";
    }

    if (remoteConfig) {
      const remote = fetchRemoteUsage(ctx, remoteConfig);
      if (remote.ok) {
        return {
          plan: "Go",
          lines: buildRemoteLines(ctx, remote.data, readNowMs()),
        };
      }
      const badge = remoteWarningBadge(ctx, remote.reason);
      return {
        plan: "Go",
        lines: [badge].concat(buildLocalLines(ctx, history, readNowMs())),
      };
    }

    if (!history.ok) {
      return { plan: "Go", lines: buildSoftEmptyLines(ctx) };
    }
    const rowsResult = loadHistory(ctx);
    if (!rowsResult.ok) {
      return { plan: "Go", lines: buildSoftEmptyLines(ctx) };
    }
    return {
      plan: "Go",
      lines: buildProgressLines(ctx, rowsResult.rows, readNowMs()),
    };
  }

  globalThis.__openusage_plugin = { id: PROVIDER_ID, probe };
})();
