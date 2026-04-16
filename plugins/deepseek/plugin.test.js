import { beforeEach, describe, expect, it, vi } from "vitest"
import { makeCtx } from "../test-helpers.js"

const loadPlugin = async () => {
  await import("./plugin.js")
  return globalThis.__openusage_plugin
}

const mockEnvWithKey = (ctx, key) => {
  ctx.host.env.get.mockImplementation((name) => (name === "DEEPSEEK_API_KEY" ? key : null))
}

const BALANCE_RESPONSE_USD = {
  is_available: true,
  balance_infos: [
    {
      currency: "USD",
      total_balance: "3.50",
      granted_balance: "0.00",
      topped_up_balance: "5.00",
    },
  ],
}

const BALANCE_RESPONSE_CNY = {
  is_available: true,
  balance_infos: [
    {
      currency: "CNY",
      total_balance: "18.00",
      granted_balance: "8.00",
      topped_up_balance: "20.00",
    },
  ],
}

const BALANCE_RESPONSE_UNAVAILABLE = {
  is_available: false,
  balance_infos: [
    {
      currency: "USD",
      total_balance: "0.00",
      granted_balance: "0.00",
      topped_up_balance: "5.00",
    },
  ],
}

const BALANCE_RESPONSE_EMPTY = {
  is_available: true,
  balance_infos: [],
}

const BALANCE_RESPONSE_WITH_GRANT = {
  is_available: true,
  balance_infos: [
    {
      currency: "USD",
      total_balance: "12.00",
      granted_balance: "10.00",
      topped_up_balance: "5.00",
    },
  ],
}

const mockHttp = (ctx, response) => {
  ctx.host.http.request.mockImplementation(() => ({
    status: 200,
    bodyText: JSON.stringify(response || BALANCE_RESPONSE_USD),
  }))
}

describe("deepseek plugin", () => {
  beforeEach(() => {
    delete globalThis.__openusage_plugin
    vi.resetModules()
  })

  it("throws when no env var set", async () => {
    const ctx = makeCtx()
    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("No DEEPSEEK_API_KEY found")
  })

  it("renders balance as text line with dollar symbol for USD", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, BALANCE_RESPONSE_USD)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.plan).toBe("Pay-per-use")

    const balance = result.lines.find((l) => l.label === "Balance")
    expect(balance).toBeTruthy()
    expect(balance.type).toBe("text")
    expect(balance.value).toBe("$3.50")
  })

  it("renders Active status badge when available", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, BALANCE_RESPONSE_USD)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const status = result.lines.find((l) => l.label === "Status")
    expect(status).toBeTruthy()
    expect(status.type).toBe("badge")
    expect(status.text).toBe("Active")
    expect(status.color).toBe("#22c55e")
  })

  it("renders Insufficient balance badge when unavailable", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, BALANCE_RESPONSE_UNAVAILABLE)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const status = result.lines.find((l) => l.label === "Status")
    expect(status).toBeTruthy()
    expect(status.text).toBe("Insufficient balance")
    expect(status.color).toBe("#ef4444")
  })

  it("handles CNY balance with yen symbol", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, BALANCE_RESPONSE_CNY)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const balance = result.lines.find((l) => l.label === "Balance")
    expect(balance).toBeTruthy()
    expect(balance.type).toBe("text")
    expect(balance.value).toBe("\u00a518.00")

    const toppedUp = result.lines.find((l) => l.label === "Topped up")
    expect(toppedUp).toBeTruthy()
    expect(toppedUp.value).toBe("\u00a520.00")

    const granted = result.lines.find((l) => l.label === "Granted")
    expect(granted).toBeTruthy()
    expect(granted.value).toBe("\u00a58.00")
  })

  it("shows No usage data when balance_infos is empty and is_available is missing", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, { balance_infos: [] })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines).toHaveLength(1)
    expect(result.lines[0].text).toBe("No usage data")
    expect(result.lines[0].color).toBe("#a3a3a3")
  })

  it("shows Active badge alongside empty balance_infos when is_available is true", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, BALANCE_RESPONSE_EMPTY)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const status = result.lines.find((l) => l.label === "Status")
    expect(status).toBeTruthy()
    expect(status.text).toBe("Active")
  })

  it("shows Granted line when granted balance is positive", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, BALANCE_RESPONSE_WITH_GRANT)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const balance = result.lines.find((l) => l.label === "Balance")
    expect(balance).toBeTruthy()
    expect(balance.value).toBe("$12.00")

    const granted = result.lines.find((l) => l.label === "Granted")
    expect(granted).toBeTruthy()
    expect(granted.value).toBe("$10.00")

    const toppedUp = result.lines.find((l) => l.label === "Topped up")
    expect(toppedUp).toBeTruthy()
    expect(toppedUp.value).toBe("$5.00")
  })

  it("does not show Topped up line when topped_up_balance is zero", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, {
      is_available: true,
      balance_infos: [
        {
          currency: "USD",
          total_balance: "5.00",
          granted_balance: "10.00",
          topped_up_balance: "0.00",
        },
      ],
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const toppedUp = result.lines.find((l) => l.label === "Topped up")
    expect(toppedUp).toBeUndefined()
  })

  it("throws on 401 response", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-bad-key")
    ctx.host.http.request.mockImplementation(() => ({ status: 401, bodyText: "" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("API key invalid")
  })

  it("throws on 403 response", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-bad-key")
    ctx.host.http.request.mockImplementation(() => ({ status: 403, bodyText: "" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("API key invalid")
  })

  it("throws on HTTP 500 response", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    ctx.host.http.request.mockImplementation(() => ({ status: 500, bodyText: "" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("HTTP 500")
  })

  it("throws on network exception", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    ctx.host.http.request.mockImplementation(() => {
      throw new Error("ECONNREFUSED")
    })

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("Balance request failed. Check your connection.")
  })

  it("throws on invalid JSON response", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    ctx.host.http.request.mockImplementation(() => ({ status: 200, bodyText: "not-json" }))

    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("Balance response invalid")
  })

  it("sends correct Authorization header", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-my-secret-key")
    mockHttp(ctx, BALANCE_RESPONSE_USD)

    const plugin = await loadPlugin()
    plugin.probe(ctx)

    const callOpts = ctx.host.http.request.mock.calls[0][0]
    expect(callOpts.headers.Authorization).toBe("Bearer sk-my-secret-key")
    expect(callOpts.url).toBe("https://api.deepseek.com/user/balance")
    expect(callOpts.method).toBe("GET")
  })

  it("prefers USD over CNY when both present", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, {
      is_available: true,
      balance_infos: [
        {
          currency: "CNY",
          total_balance: "18.00",
          granted_balance: "0.00",
          topped_up_balance: "20.00",
        },
        {
          currency: "USD",
          total_balance: "3.50",
          granted_balance: "0.00",
          topped_up_balance: "5.00",
        },
      ],
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const balance = result.lines.find((l) => l.label === "Balance")
    expect(balance).toBeTruthy()
    expect(balance.value).toBe("$3.50")
  })

  it("does not show Granted line when granted_balance is zero", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, BALANCE_RESPONSE_USD)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const granted = result.lines.find((l) => l.label === "Granted")
    expect(granted).toBeUndefined()
  })

  it("shows Topped up line with correct value for USD", async () => {
    const ctx = makeCtx()
    mockEnvWithKey(ctx, "sk-test-key")
    mockHttp(ctx, BALANCE_RESPONSE_USD)

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const toppedUp = result.lines.find((l) => l.label === "Topped up")
    expect(toppedUp).toBeTruthy()
    expect(toppedUp.value).toBe("$5.00")
  })
})
