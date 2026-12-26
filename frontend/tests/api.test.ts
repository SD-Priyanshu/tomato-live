import { afterEach, expect, it, vi } from "vitest";
import { api, getErrorMessage } from "../src/api";

afterEach(() => { vi.unstubAllGlobals(); });

it("sends authenticated support requests with a deadline and preserves fallback mode", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ mode: "fallback" }));
  vi.stubGlobal("fetch", fetcher);
  await expect(api("/api/support/ask", "fixture", {
    method: "POST", body: JSON.stringify({ question: "Why is it late?" })
  })).resolves.toEqual({ mode: "fallback" });
  const options = fetcher.mock.calls[0][1];
  expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer fixture");
  expect(options?.signal).toBeInstanceOf(AbortSignal);
});

it("preserves throttling advice and request IDs", async () => {
  vi.stubGlobal("fetch", async () => Response.json({
    error: { code: "RATE_LIMITED", message: "Slow down.", request_id: "abc" }
  }, { status: 429, headers: { "Retry-After": "3" } }));
  expect(await api("/api/orders").catch(getErrorMessage))
    .toBe("Slow down. Retry in 3 seconds. (request abc)");
});
