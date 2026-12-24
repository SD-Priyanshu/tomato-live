/* global console, process, sessionStorage */
// Run only against a local compose.aws.yaml rehearsal with EVAL_ORIGIN=https://localhost.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const port = Number(process.env.DEMO_TLS_PORT || 18445);
assert(Number.isInteger(port) && port > 0 && port <= 65535);
const root = "https://localhost";
const browser = await chromium.launch({
  channel: "msedge",
  args: ["--host-resolver-rules=MAP localhost:443 127.0.0.1:" + port],
});
const limits = { Riders: 10, Orders: 20, Restaurants: 4, Customers: 10, "Rider capacity": 2, "Duration (seconds)": 90 };
const runs = root + "/api/control/demo/runs";
try {
  for (const blocked of [false, true]) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, serviceWorkers: "block" });
    let tiles = 0, posts = 0;
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (request.url().startsWith(root + "/")) {
        if (request.url() === runs && request.method() === "POST") posts++;
        return route.continue();
      }
      if (!request.url().startsWith("https://tile.openstreetmap.org/")) return route.abort();
      tiles++;
      if (request.headers().referer !== root + "/") errors.push("Missing or incorrect tile referrer");
      // A blocked tile can still contain a perfectly decodable image.
      return route.fulfill({
        status: blocked ? 403 : 200,
        headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=604800" },
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"></svg>',
      });
    });
    const response = await page.goto(root + "/?private=test");
    assert.equal(response.headers()["referrer-policy"], "strict-origin-when-cross-origin");
    const map = page.locator(".cc-city");
    if (!blocked) {
      await map.locator(".leaflet-tile-loaded").first().waitFor();
      assert.match(await map.locator(".leaflet-control-attribution").innerText(), /OpenStreetMap contributors/);
      assert(tiles > 0);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    await map.getByRole("status").waitFor();
    await map.locator(".leaflet-tile").first().waitFor({ state: "detached" });
    const initial = tiles;
    assert(initial > 0);
    const click = (name) => page.getByRole("button", { name, exact: true }).click();
    const start = () => click("Start Simulation");
    const field = (name) => page.getByLabel(name, { exact: true });
    for (const [label, max] of Object.entries(limits)) {
      const input = field(label);
      for (const [key, expected] of Object.entries({ min: 1, max, step: 1 }))
        assert.equal(await input.getAttribute(key), String(expected));
      const original = await input.inputValue();
      for (const value of ["", "0", "-1", "1.5", String(max + 1)]) {
        await input.fill(value);
        await start();
        assert((await page.getByRole("alert").innerText()).includes(label + " must be a whole number"));
      }
      await input.fill(original);
    }
    await field("Duration (seconds)").fill("1");
    await start();
    assert.match(await page.getByRole("alert").innerText(), /Allow at least/);
    assert.equal(posts, 0);
    await click("Test Scenarios");
    await click("Simulation");
    await map.getByRole("status").waitFor();
    for (const maximum of [false, true]) {
      for (const [name, max] of Object.entries(limits)) await field(name).fill(String(maximum ? max : 1));
      const accepted = page.waitForResponse((r) => r.url() === runs);
      await start();
      const result = await accepted;
      assert.equal(result.status(), 202);
      const run = await result.json();
      assert.equal(run.config.orders, maximum ? 20 : 1);
      const completed = page.waitForResponse(async (r) =>
        r.url() === runs + "/" + run.id && r.ok() && (await r.json()).state === "COMPLETE",
      { timeout: 155000 });
      await map.locator('path[fill="#e34233"]').first().waitFor();
      await map.locator('path[stroke="#153452"]').first().waitFor();
      await map.locator('path[stroke="white"]:not([fill="#e34233"])').first().waitFor();
      const final = await (await completed).json();
      assert.equal(final.id, run.id);
      assert.equal(final.metrics.delivered, run.config.orders);
      await page.getByText("Complete", { exact: true }).waitFor();
      assert.equal(await map.locator('path[stroke="#153452"]').count(), run.config.orders);
      assert.equal(tiles, initial);
      console.log("Completed", run.config.orders, "orders with blocked tiles");
    }
    assert.equal(posts, 2);
    // Exercise the hosted API independently of form constraints.
    const session = await page.evaluate(() => sessionStorage.getItem("tomato-demo"));
    const config = { riders: 1, orders: 1, restaurants: 1, customers: 1, capacity: 1, duration: 20,
      rate: 1, lat: 28.6139, lng: 77.209, ignore: 0, offline: 0 };
    for (const override of [{ orders: 21 }, { capacity: 1.5 }]) {
      const rejected = await page.request.post("https://127.0.0.1:" + port + "/api/control/demo/runs", {
        headers: { Origin: root, "X-Tomato-Demo": "1", "X-Demo-Session": session },
        data: { config: { ...config, ...override } },
      });
      assert.equal(rejected.status(), 400);
    }
    assert.deepEqual(errors, []);
    console.log("Tile referrer, attribution, fallback, input bounds and live markers passed");
  }
} finally {
  await browser.close();
}
