import { beforeEach, describe, expect, it, vi } from "vitest"
import { makeCtx } from "../test-helpers.js"

const loadPlugin = async () => {
  await import("./plugin.js")
  return globalThis.__openusage_plugin
}

const mockEnvWithKey = (ctx, key) => {
  ctx.host.env.get.mockImplementation((name) => (name === "OLLAMA_API_KEY" ? key : null))
}

const mockEnvWithSession = (ctx, session) => {
  ctx.host.env.get.mockImplementation((name) => (name === "OLLAMA_SESSION" ? session : null))
}

const mockEnvWithBoth = (ctx, key, session) => {
  ctx.host.env.get.mockImplementation((name) => {
    if (name === "OLLAMA_API_KEY") return key
    if (name === "OLLAMA_SESSION") return session
    return null
  })
}

const FREE_PLAN_HTML = `
<h2 class="text-xl font-medium flex items-center space-x-2">
  <span>Cloud Usage</span>
  <span
    class="text-xs font-normal px-2 py-0.5 rounded-full bg-neutral-100 text-neutral-600 capitalize"
    >free</span
  >
</h2>
<div>
  <div class="flex justify-between mb-2">
    <span class="text-sm">Session usage</span>
    <span class="text-sm">0% used</span>
  </div>
  <div class="w-full border rounded-full h-2 overflow-hidden">
    <div class="h-full rounded-full bg-neutral-300" style="width: 0%"></div>
  </div>
  <div class="text-xs text-neutral-500 mt-1 local-time" data-time="2026-04-16T19:00:00Z">Resets in 3 hours</div>
</div>
<div>
  <div class="flex justify-between mb-2">
    <span class="text-sm">Weekly usage</span>
    <span class="text-sm">0% used</span>
  </div>
  <div class="w-full border rounded-full h-2 overflow-hidden">
    <div class="h-full rounded-full bg-neutral-300" style="width: 0%"></div>
  </div>
  <div class="text-xs text-neutral-500 mt-1 local-time" data-time="2026-04-20T00:00:00Z">Resets in 3 days</div>
</div>
`

const PRO_PARTIAL_HTML = `
<h2 class="text-xl font-medium flex items-center space-x-2">
  <span>Cloud Usage</span>
  <span
    class="text-xs font-normal px-2 py-0.5 rounded-full bg-neutral-100 text-neutral-600 capitalize"
    >pro</span
  >
</h2>
<div>
  <div class="flex justify-between mb-2">
    <span class="text-sm">Session usage</span>
    <span class="text-sm">25% used</span>
  </div>
  <div class="w-full border rounded-full h-2 overflow-hidden">
    <div class="h-full rounded-full bg-neutral-300" style="width: 25%"></div>
  </div>
  <div class="text-xs text-neutral-500 mt-1 local-time" data-time="2026-04-17T02:00:00Z">Resets in 2 hours</div>
</div>
<div>
  <div class="flex justify-between mb-2">
    <span class="text-sm">Weekly usage</span>
    <span class="text-sm">60% used</span>
  </div>
  <div class="w-full border rounded-full h-2 overflow-hidden">
    <div class="h-full rounded-full bg-neutral-300" style="width: 60%"></div>
  </div>
  <div class="text-xs text-neutral-500 mt-1 local-time" data-time="2026-04-21T00:00:00Z">Resets in 4 days</div>
</div>
`

const DECIMAL_USAGE_HTML = `
<span
  class="text-xs font-normal px-2 py-0.5 rounded-full bg-neutral-100 text-neutral-600 capitalize"
  >free</span
>
<span class="text-sm">Session usage</span>
<span class="text-sm">6.7% used</span>
<div class="local-time" data-time="2026-04-16T21:00:00Z">Resets in 5 hours</div>
<span class="text-sm">Weekly usage</span>
<span class="text-sm">17.3% used</span>
<div class="local-time" data-time="2026-04-20T00:00:00Z">Resets in 3 days</div>
`

const mockHttp = (ctx, html, status = 200) => {
  ctx.host.http.request.mockImplementation(() => ({
    status: status,
    bodyText: html || FREE_PLAN_HTML,
  }))
}

describe("ollama plugin", () => {
  beforeEach(() => {
    delete globalThis.__openusage_plugin
    vi.resetModules()
  })

  it("throws when no env vars are set", async () => {
    const ctx = makeCtx()
    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("No OLLAMA_API_KEY or OLLAMA_SESSION found")
  })

  it("parses free plan with 0% usage correctly", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "test-key")
    mockHttp(ctx, FREE_PLAN_HTML)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.plan).toBe("Free")
    expect(result.lines).toHaveLength(2)

    const session = result.lines[0]
    expect(session.type).toBe("progress")
    expect(session.label).toBe("Session")
    expect(session.used).toBe(0)
    expect(session.limit).toBe(100)
    expect(session.format).toEqual({ kind: "percent" })
    expect(session.resetsAt).toBe("2026-04-16T19:00:00.000Z")
    expect(session.periodDurationMs).toBe(5 * 60 * 60 * 1000)

    const weekly = result.lines[1]
    expect(weekly.type).toBe("progress")
    expect(weekly.label).toBe("Weekly")
    expect(weekly.used).toBe(0)
    expect(weekly.limit).toBe(100)
    expect(weekly.resetsAt).toBe("2026-04-20T00:00:00.000Z")
    expect(weekly.periodDurationMs).toBe(7 * 24 * 60 * 60 * 1000)
  })

  it("parses pro plan with partial usage", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "test-key")
    mockHttp(ctx, PRO_PARTIAL_HTML)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.plan).toBe("Pro")
    expect(result.lines[0].used).toBe(25)
    expect(result.lines[1].used).toBe(60)
  })

  it("parses decimal percentages correctly", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "test-key")
    mockHttp(ctx, DECIMAL_USAGE_HTML)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines[0].used).toBe(6.7)
    expect(result.lines[1].used).toBe(17.3)
  })

  it("extracts reset times as ISO strings", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "test-key")
    mockHttp(ctx, PRO_PARTIAL_HTML)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines[0].resetsAt).toBe("2026-04-17T02:00:00.000Z")
    expect(result.lines[1].resetsAt).toBe("2026-04-21T00:00:00.000Z")
  })

  it("sends Bearer auth header with API key", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "my-ollama-key")
    mockHttp(ctx, FREE_PLAN_HTML)

    const plugin = await loadPlugin()
    plugin.probe(ctx)

    const callOpts = ctx.host.http.request.mock.calls[0][0]
    expect(callOpts.headers.Authorization).toBe("Bearer my-ollama-key")
    expect(callOpts.url).toBe("https://ollama.com/settings")
    expect(callOpts.method).toBe("GET")
  })

  it("falls back to cookie when only OLLAMA_SESSION is set", async () => {
    const ctx = makeCtx()
    mockEnvWithSession(ctx, "encrypted-session-value")
    mockHttp(ctx, FREE_PLAN_HTML)

    const plugin = await loadPlugin()
    plugin.probe(ctx)

    const callOpts = ctx.host.http.request.mock.calls[0][0]
    expect(callOpts.headers.Cookie).toBe("__Secure-session=encrypted-session-value")
    expect(callOpts.headers.Authorization).toBeUndefined()
  })

  it("falls back to cookie when Bearer returns 401", async () => {
    const ctx = makeCtx()
    mockEnvWithBoth(ctx, "bad-key", "good-session")
    ctx.host.http.request.mockImplementation((opts) => {
      if (opts.headers.Authorization) {
        return { status: 401, bodyText: "" }
      }
      return { status: 200, bodyText: FREE_PLAN_HTML }
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines).toHaveLength(2)
    expect(ctx.host.http.request).toHaveBeenCalledTimes(2)
  })

  it("falls back to cookie when Bearer returns 403", async () => {
    const ctx = makeCtx()
    mockEnvWithBoth(ctx, "bad-key", "good-session")
    ctx.host.http.request.mockImplementation((opts) => {
      if (opts.headers.Authorization) {
        return { status: 403, bodyText: "" }
      }
      return { status: 200, bodyText: FREE_PLAN_HTML }
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines).toHaveLength(2)
    expect(ctx.host.http.request).toHaveBeenCalledTimes(2)
  })

  it("falls back to cookie when Bearer returns 303 redirect", async () => {
    const ctx = makeCtx()
    mockEnvWithBoth(ctx, "test-key", "good-session")
    ctx.host.http.request.mockImplementation((opts) => {
      if (opts.headers.Authorization) {
        return { status: 303, bodyText: "" }
      }
      return { status: 200, bodyText: FREE_PLAN_HTML }
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines).toHaveLength(2)
    expect(ctx.host.http.request).toHaveBeenCalledTimes(2)
    const cookieCall = ctx.host.http.request.mock.calls[1][0]
    expect(cookieCall.headers.Cookie).toBeDefined()
  })

  it("throws on 303 when only API key is set", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "test-key")
    ctx.host.http.request.mockImplementation(() => ({ status: 303, bodyText: "" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("API key not accepted")
  })

  it("throws on HTTP 500 even when cookie is available", async () => {
    const ctx = makeCtx()
    mockEnvWithBoth(ctx, "test-key", "good-session")
    ctx.host.http.request.mockImplementation(() => ({ status: 500, bodyText: "" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("HTTP 500")
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1)
  })

  it("strips __Secure-session= prefix from OLLAMA_SESSION", async () => {
    const ctx = makeCtx()
    mockEnvWithSession(ctx, "__Secure-session=actual-value")
    mockHttp(ctx, FREE_PLAN_HTML)

    const plugin = await loadPlugin()
    plugin.probe(ctx)

    const callOpts = ctx.host.http.request.mock.calls[0][0]
    expect(callOpts.headers.Cookie).toBe("__Secure-session=actual-value")
  })

  it("throws on 401 when only API key is set", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "bad-key")
    ctx.host.http.request.mockImplementation(() => ({ status: 401, bodyText: "" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("API key not accepted")
  })

  it("throws on expired session cookie", async () => {
    const ctx = makeCtx()
    mockEnvWithSession(ctx, "expired-cookie")
    ctx.host.http.request.mockImplementation(() => ({ status: 403, bodyText: "" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("Session cookie expired or invalid")
  })

  it("throws on HTTP 500", async () => {
    const ctx = makeCtx()
    mockEnvWithSession(ctx, "valid-cookie")
    ctx.host.http.request.mockImplementation(() => ({ status: 500, bodyText: "" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("HTTP 500")
  })

  it("throws on network exception", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "test-key")
    ctx.host.http.request.mockImplementation(() => {
      throw new Error("ECONNREFUSED")
    })

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("Settings request failed. Check your connection.")
  })

  it("throws when HTML has no usage data", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "test-key")
    mockHttp(ctx, "<html><body>No usage here</body></html>")

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("Could not parse usage data")
  })

  it("handles missing plan gracefully", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "test-key")
    mockHttp(ctx, `
      <span class="text-sm">Session usage</span>
      <span class="text-sm">10% used</span>
      <div class="local-time" data-time="2026-04-16T19:00:00Z"></div>
      <span class="text-sm">Weekly usage</span>
      <span class="text-sm">20% used</span>
      <div class="local-time" data-time="2026-04-20T00:00:00Z"></div>
    `)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.plan).toBeUndefined()
    expect(result.lines[0].used).toBe(10)
    expect(result.lines[1].used).toBe(20)
  })
})
