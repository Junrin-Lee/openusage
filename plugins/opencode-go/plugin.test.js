import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeCtx } from "../test-helpers.js";

const AUTH_PATH = "~/.local/share/opencode/auth.json";

const loadPlugin = async () => {
  await import("./plugin.js");
  return globalThis.__openusage_plugin;
};

function setAuth(ctx, value = "go-key") {
  ctx.host.fs.writeText(
    AUTH_PATH,
    JSON.stringify({
      "opencode-go": { type: "api-key", key: value },
    }),
  );
}

function setHistoryQuery(ctx, rows, options = {}) {
  const list = Array.isArray(rows) ? rows : [];
  ctx.host.sqlite.query.mockImplementation((dbPath, sql) => {
    expect(dbPath).toBe("~/.local/share/opencode/opencode.db");

    if (String(sql).includes("SELECT 1 AS present")) {
      if (options.assertFilters !== false) {
        expect(String(sql)).toContain(
          "json_extract(data, '$.providerID') = 'opencode-go'",
        );
        expect(String(sql)).toContain(
          "json_extract(data, '$.role') = 'assistant'",
        );
        expect(String(sql)).toContain(
          "json_type(data, '$.cost') IN ('integer', 'real')",
        );
      }
      return JSON.stringify(list.length > 0 ? [{ present: 1 }] : []);
    }

    if (options.assertFilters !== false) {
      expect(String(sql)).toContain(
        "json_extract(data, '$.providerID') = 'opencode-go'",
      );
      expect(String(sql)).toContain(
        "json_extract(data, '$.role') = 'assistant'",
      );
      expect(String(sql)).toContain(
        "json_type(data, '$.cost') IN ('integer', 'real')",
      );
      expect(String(sql)).toContain(
        "COALESCE(json_extract(data, '$.time.created'), time_created)",
      );
    }

    return JSON.stringify(list);
  });
}

describe("opencode-go plugin", () => {
  beforeEach(() => {
    delete globalThis.__openusage_plugin;
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("ships plugin metadata with links and expected line layout", () => {
    const manifest = JSON.parse(
      readFileSync("plugins/opencode-go/plugin.json", "utf8"),
    );

    expect(manifest.id).toBe("opencode-go");
    expect(manifest.name).toBe("OpenCode Go");
    expect(manifest.brandColor).toBe("#000000");
    expect(manifest.links).toEqual([
      { label: "Console", url: "https://opencode.ai/auth" },
      { label: "Docs", url: "https://opencode.ai/docs/go/" },
    ]);
    expect(manifest.lines).toEqual([
      { type: "progress", label: "Session", scope: "overview", primaryOrder: 1 },
      { type: "progress", label: "Weekly", scope: "overview" },
      { type: "progress", label: "Monthly", scope: "detail" },
    ]);
  });

  it("throws when neither auth nor local history is present", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, []);

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow(
      "OpenCode Go not detected. Log in with OpenCode Go or use it locally first.",
    );
  });

  it("enables with auth only and returns zeroed bars", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setAuth(ctx);
    setHistoryQuery(ctx, []);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.plan).toBe("Go");
    expect(result.lines.map((line) => line.label)).toEqual([
      "Session",
      "Weekly",
      "Monthly",
    ]);
    expect(result.lines.every((line) => line.used === 0)).toBe(true);
    expect(result.lines[0].resetsAt).toBe("2026-03-06T17:00:00.000Z");
    expect(result.lines[1].resetsAt).toBe("2026-03-09T00:00:00.000Z");
    expect(result.lines[2].resetsAt).toBe("2026-04-01T00:00:00.000Z");
  });

  it("enables with history only when auth is absent", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-06T11:00:00.000Z"), cost: 3 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.plan).toBe("Go");
    expect(result.lines[0].used).toBe(25);
  });

  it("uses row timestamp fallback when JSON timestamp is missing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-06T09:30:00.000Z"), cost: 1.2 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.lines[0].used).toBe(10);
    expect(result.lines[0].resetsAt).toBe("2026-03-06T14:30:00.000Z");
  });

  it("counts only the rolling 5h window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-06T06:30:00.000Z"), cost: 9 },
      { createdMs: Date.parse("2026-03-06T08:00:00.000Z"), cost: 2.4 },
      { createdMs: Date.parse("2026-03-06T10:00:00.000Z"), cost: 1.2 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.lines[0].used).toBe(30);
    expect(result.lines[0].resetsAt).toBe("2026-03-06T13:00:00.000Z");
  });

  it("uses UTC Monday boundaries for weekly aggregation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-01T23:59:59.000Z"), cost: 10 },
      { createdMs: Date.parse("2026-03-02T00:00:00.000Z"), cost: 6 },
      { createdMs: Date.parse("2026-03-05T09:00:00.000Z"), cost: 3 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);
    const weeklyLine = result.lines.find((line) => line.label === "Weekly");

    expect(weeklyLine.used).toBe(30);
    expect(weeklyLine.resetsAt).toBe("2026-03-09T00:00:00.000Z");
  });

  it("uses the earliest local usage timestamp as the monthly anchor", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-02-25T07:53:16.000Z"), cost: 2.181 },
      { createdMs: Date.parse("2026-03-01T00:00:00.000Z"), cost: 0.2 },
      { createdMs: Date.parse("2026-03-04T12:00:00.000Z"), cost: 0.2904 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);
    const monthlyLine = result.lines.find((line) => line.label === "Monthly");

    expect(monthlyLine.used).toBe(4.5);
    expect(monthlyLine.resetsAt).toBe("2026-03-25T07:53:16.000Z");
    expect(monthlyLine.periodDurationMs).toBe(28 * 24 * 60 * 60 * 1000);
  });

  it("clamps percentages at 100", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-06T11:00:00.000Z"), cost: 40 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.lines[0].used).toBe(100);
  });

  it("returns a soft empty state when sqlite is unreadable but auth exists", async () => {
    const ctx = makeCtx();
    setAuth(ctx);
    ctx.host.sqlite.query.mockImplementation(() => {
      throw new Error("disk I/O error");
    });

    const plugin = await loadPlugin();
    expect(plugin.probe(ctx)).toEqual({
      plan: "Go",
      lines: [
        {
          type: "badge",
          label: "Status",
          text: "No usage data",
          color: "#a3a3a3",
        },
      ],
    });
  });

  it("returns a soft empty state when sqlite returns malformed JSON and auth exists", async () => {
    const ctx = makeCtx();
    setAuth(ctx);
    ctx.host.sqlite.query.mockReturnValue("not-json");

    const plugin = await loadPlugin();
    expect(plugin.probe(ctx)).toEqual({
      plan: "Go",
      lines: [
        {
          type: "badge",
          label: "Status",
          text: "No usage data",
          color: "#a3a3a3",
        },
      ],
    });
  });

  describe("remote truth (cookie + workspace)", () => {
    const DEFAULT_HASH =
      "c7389bd0e731f80f49593e5ee53835475f4e28594dd6bd83eb229bab753498cd";
    // Synthetic fixtures. Do NOT paste real workspace ids / cookies here.
    const WORKSPACE = "wrk_01TESTTESTTESTTESTTESTTEST";
    const COOKIE_VALUE = "Fe26.2**" + "a".repeat(64);

    const SUCCESS_BODY =
      ';0x00000128;((self.$R=self.$R||{})["server-fn:11"]=[],' +
      '($R=>$R[0]={mine:!0,useBalance:!1,' +
      'rollingUsage:$R[1]={status:"ok",resetInSec:15522,usagePercent:0},' +
      'weeklyUsage:$R[2]={status:"ok",resetInSec:212775,usagePercent:15},' +
      'monthlyUsage:$R[3]={status:"ok",resetInSec:2230308,usagePercent:7}' +
      '})($R["server-fn:11"]))';

    function setEnv(ctx, map) {
      ctx.host.env.get.mockImplementation((name) => map[name] ?? null);
    }

    function expectUsageRequest(call) {
      const opts = call[0];
      // GET, not POST: SolidStart server-fns treat POST as a mutation that
      // requires workspace-member actor binding, while GET accepts the
      // account-level actor we get from the browser auth cookie.
      expect(opts.method).toBe("GET");
      expect(opts.url).toContain("https://opencode.ai/_server?id=" + DEFAULT_HASH);
      expect(opts.url).toContain("args=");
      expect(decodeURIComponent(opts.url.split("args=")[1])).toContain(WORKSPACE);
      expect(opts.headers.Cookie).toBe("auth=" + COOKIE_VALUE);
      expect(opts.headers["x-server-id"]).toBe(DEFAULT_HASH);
      expect(opts.headers["x-server-instance"]).toBe("server-fn:11");
      // GET must not carry a POST body content-type
      expect(opts.headers["content-type"]).toBeUndefined();
      expect(opts.headers["Content-Type"]).toBeUndefined();
    }

    it("fetches remote usage and returns progress lines from server values", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-04-17T12:00:00.000Z"));

      const ctx = makeCtx();
      setAuth(ctx);
      setHistoryQuery(ctx, []);
      setEnv(ctx, {
        OPENCODE_USAGE_AUTH_COOKIE: COOKIE_VALUE,
        OPENCODE_USAGE_WORKSPACE_ID: WORKSPACE,
      });
      ctx.host.http.request.mockReturnValue({ status: 200, bodyText: SUCCESS_BODY });

      const plugin = await loadPlugin();
      const result = plugin.probe(ctx);

      expect(result.plan).toBe("Go");
      expect(result.lines.map((l) => l.label)).toEqual(["Session", "Weekly", "Monthly"]);
      expect(result.lines[0].used).toBe(0);
      expect(result.lines[1].used).toBe(15);
      expect(result.lines[2].used).toBe(7);

      expect(result.lines[0].resetsAt).toBe(
        new Date(Date.parse("2026-04-17T12:00:00.000Z") + 15522 * 1000).toISOString(),
      );
      expect(result.lines[1].resetsAt).toBe(
        new Date(Date.parse("2026-04-17T12:00:00.000Z") + 212775 * 1000).toISOString(),
      );
      expect(result.lines[2].resetsAt).toBe(
        new Date(Date.parse("2026-04-17T12:00:00.000Z") + 2230308 * 1000).toISOString(),
      );

      expect(ctx.host.http.request).toHaveBeenCalledTimes(1);
      expectUsageRequest(ctx.host.http.request.mock.calls[0]);
    });

    it("strips leading 'auth=' if the user pastes the full cookie string", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-04-17T12:00:00.000Z"));

      const ctx = makeCtx();
      setAuth(ctx);
      setHistoryQuery(ctx, []);
      setEnv(ctx, {
        OPENCODE_USAGE_AUTH_COOKIE: "auth=" + COOKIE_VALUE,
        OPENCODE_USAGE_WORKSPACE_ID: WORKSPACE,
      });
      ctx.host.http.request.mockReturnValue({ status: 200, bodyText: SUCCESS_BODY });

      const plugin = await loadPlugin();
      plugin.probe(ctx);

      expect(ctx.host.http.request.mock.calls[0][0].headers.Cookie).toBe(
        "auth=" + COOKIE_VALUE,
      );
    });

    it("falls back to local with warning badge on 302 (cookie expired)", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

      const ctx = makeCtx();
      setAuth(ctx);
      setHistoryQuery(ctx, [
        { createdMs: Date.parse("2026-03-06T11:00:00.000Z"), cost: 3 },
      ]);
      setEnv(ctx, {
        OPENCODE_USAGE_AUTH_COOKIE: COOKIE_VALUE,
        OPENCODE_USAGE_WORKSPACE_ID: WORKSPACE,
      });
      ctx.host.http.request.mockReturnValue({ status: 302, bodyText: "" });

      const plugin = await loadPlugin();
      const result = plugin.probe(ctx);

      expect(result.lines[0]).toEqual({
        type: "badge",
        label: "Truth",
        text: "Re-paste OPENCODE_USAGE_AUTH_COOKIE - using local est.",
        color: "#f59e0b",
      });
      expect(result.lines.slice(1).map((l) => l.label)).toEqual([
        "Session",
        "Weekly",
        "Monthly",
      ]);
      expect(result.lines[1].used).toBe(25);
    });

    it("falls back with 'schema changed' badge when the body fails to parse", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

      const ctx = makeCtx();
      setAuth(ctx);
      setHistoryQuery(ctx, []);
      setEnv(ctx, {
        OPENCODE_USAGE_AUTH_COOKIE: COOKIE_VALUE,
        OPENCODE_USAGE_WORKSPACE_ID: WORKSPACE,
      });
      ctx.host.http.request.mockReturnValue({
        status: 200,
        bodyText: "something totally different",
      });

      const plugin = await loadPlugin();
      const result = plugin.probe(ctx);

      expect(result.lines[0]).toMatchObject({
        type: "badge",
        label: "Truth",
        text: "Remote schema changed - using local est.",
      });
    });

    it("falls back with 'unreachable' badge when the request throws", async () => {
      const ctx = makeCtx();
      setAuth(ctx);
      setHistoryQuery(ctx, []);
      setEnv(ctx, {
        OPENCODE_USAGE_AUTH_COOKIE: COOKIE_VALUE,
        OPENCODE_USAGE_WORKSPACE_ID: WORKSPACE,
      });
      ctx.host.http.request.mockImplementation(() => {
        throw new Error("connection reset");
      });

      const plugin = await loadPlugin();
      const result = plugin.probe(ctx);

      expect(result.lines[0]).toMatchObject({
        type: "badge",
        label: "Truth",
        text: "Remote unreachable - using local est.",
      });
    });

    it("falls back with 'unavailable' badge on 5xx", async () => {
      const ctx = makeCtx();
      setAuth(ctx);
      setHistoryQuery(ctx, []);
      setEnv(ctx, {
        OPENCODE_USAGE_AUTH_COOKIE: COOKIE_VALUE,
        OPENCODE_USAGE_WORKSPACE_ID: WORKSPACE,
      });
      ctx.host.http.request.mockReturnValue({ status: 500, bodyText: "HTTPError" });

      const plugin = await loadPlugin();
      const result = plugin.probe(ctx);

      expect(result.lines[0]).toMatchObject({
        type: "badge",
        label: "Truth",
        text: "Remote unavailable - using local est.",
      });
    });

    it("enables even when neither auth.json nor local history exists, if remote config is set", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-04-17T12:00:00.000Z"));

      const ctx = makeCtx();
      setHistoryQuery(ctx, []);
      setEnv(ctx, {
        OPENCODE_USAGE_AUTH_COOKIE: COOKIE_VALUE,
        OPENCODE_USAGE_WORKSPACE_ID: WORKSPACE,
      });
      ctx.host.http.request.mockReturnValue({ status: 200, bodyText: SUCCESS_BODY });

      const plugin = await loadPlugin();
      const result = plugin.probe(ctx);

      expect(result.plan).toBe("Go");
      expect(result.lines.map((l) => l.label)).toEqual(["Session", "Weekly", "Monthly"]);
      expect(result.lines[1].used).toBe(15);
    });

    it("honors OPENCODE_USAGE_ENDPOINT_ID override for the hash", async () => {
      const OVERRIDE_HASH = "a".repeat(64);
      const ctx = makeCtx();
      setAuth(ctx);
      setHistoryQuery(ctx, []);
      setEnv(ctx, {
        OPENCODE_USAGE_AUTH_COOKIE: COOKIE_VALUE,
        OPENCODE_USAGE_WORKSPACE_ID: WORKSPACE,
        OPENCODE_USAGE_ENDPOINT_ID: OVERRIDE_HASH,
      });
      ctx.host.http.request.mockReturnValue({ status: 200, bodyText: SUCCESS_BODY });

      const plugin = await loadPlugin();
      plugin.probe(ctx);

      const call = ctx.host.http.request.mock.calls[0][0];
      expect(call.url).toContain("id=" + OVERRIDE_HASH);
      expect(call.headers["x-server-id"]).toBe(OVERRIDE_HASH);
    });

    it("skips remote entirely when only one of cookie/workspace is set", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

      const ctx = makeCtx();
      setAuth(ctx);
      setHistoryQuery(ctx, [
        { createdMs: Date.parse("2026-03-06T11:00:00.000Z"), cost: 3 },
      ]);
      setEnv(ctx, { OPENCODE_USAGE_AUTH_COOKIE: COOKIE_VALUE });

      const plugin = await loadPlugin();
      const result = plugin.probe(ctx);

      expect(ctx.host.http.request).not.toHaveBeenCalled();
      expect(result.lines.map((l) => l.label)).toEqual(["Session", "Weekly", "Monthly"]);
      expect(result.lines[0].used).toBe(25);
    });
  });
});
