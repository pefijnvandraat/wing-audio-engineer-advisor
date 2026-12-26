const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const test = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

test("demo history stays simulated, consistent and separate from saved records", async () => {
  const html = fs.readFileSync("index.html", "utf8");
  let audio = { active: false, lastError: null, measurements: [] };
  let monitor = { active: false, channels: [], lastError: null };
  let demoConflict = false, audioUnavailable = false, deferComparisons = false, pendingComparison;
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    response.setHeader("Cache-Control", "no-store");
    if (request.method !== "GET") return response.writeHead(405).end();
    if (request.url === "/") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      return response.end(html);
    }
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/api/audio/state" && audioUnavailable)
      return response.writeHead(503).end(JSON.stringify({ error: "Synthetic status unavailable." }));
    if (request.url === "/api/demo/advice" && demoConflict)
      return response.writeHead(409).end(JSON.stringify({ error: "Demo advice is unavailable while capture is active or has failed." }));
    if (request.url === "/api/change-comparisons" && deferComparisons) {
      pendingComparison = response;
      return;
    }
    const now = new Date().toISOString();
    const fixtures = {
      "/api/healthz": { status: "ready", copilotChat: "enabled" },
      "/api/audio/devices": { supported: true, devices: [] },
      "/api/audio/state": audio.active ? { ...audio, updatedAt: now, adviceEvaluatedAt: now,
        spectrumEvaluatedAt: now } : audio,
      "/api/audio/mappings": { deviceName: "", mappings: [] },
      "/api/console/monitor": monitor,
      "/api/console/history": { observations: [], processing: [], changes: [
        { observedAt: now, ipAddress: "192.0.2.55", channel: 2, field: "SAVED_ONLY", before: "a", after: "b" }
      ] },
      "/api/advice/history": { status: {}, reviewVersion: 2, entries: [] },
      "/api/audio/history?limit=360": { status: {}, entries: [
        { observedAt: now, inputs: [{ input: 1, rmsDbfs: -44 }], overruns: 0 }
      ] },
      "/api/snapshot": { snapshot: null, comparisons: [] },
      "/api/advisor/settings": { peakThresholds: { warningDbfs: -6, criticalDbfs: -3 } },
      "/api/demo/advice": { advice: [] },
      "/api/change-comparisons": [{ change: { observedAt: now, channel: 2, field: "SAVED_ONLY" },
        status: "SAVED_ONLY", input: 1, rmsDifferenceDb: 2 }]
    };
    response.writeHead(request.url in fixtures ? 200 : 404);
    response.end(JSON.stringify(fixtures[request.url] || {}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true,
      executablePath: process.env.BROWSER_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" });
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const errors = [];
    context.on("page", child => child.on("pageerror", error => errors.push(error.message)));
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => demoCurrent() && historyRenderedMode === "demo");
    const panel = page.locator("#history-panel");
    const graph = page.locator("#history-graph");
    assert.equal(await page.locator("#history-demo-notice").isVisible(), true);
    assert.ok(await graph.locator("circle").count() >= 119);
    assert.ok(await graph.locator('line[stroke-dasharray]').count() >= 18);
    assert.match(await page.locator("#history-list").textContent(), /SIMULATED/);
    assert.match(await page.locator("#change-comparisons").textContent(), /SIMULATED.*before.*after/);
    assert.doesNotMatch(await panel.textContent(), /SAVED_ONLY|192\.0\.2\.55/);
    if (process.env.DEMO_HISTORY_SCREENSHOT)
      await panel.screenshot({ path: process.env.DEMO_HISTORY_SCREENSHOT });

    await page.locator("#history-pause").click();
    const graphBefore = await graph.innerHTML();
    await page.waitForTimeout(1200);
    assert.equal(await graph.innerHTML(), graphBefore, "pause freezes the displayed timeline");
    const comparison = await page.evaluate(() => {
      const event = demoHistoryData(historyPausedAt).changes[0];
      return `${event.beforeRms.toFixed(1)} dBFS, after ${event.afterRms.toFixed(1)} dBFS`;
    });
    assert.ok((await page.locator("#change-comparisons").textContent()).includes(comparison));
    for (const [range, minimum, maximum] of [["5", 8, 11], ["15", 28, 31], ["30", 58, 61], ["60", 118, 121]]) {
      await page.locator("#history-range").selectOption(range);
      const count = await graph.locator("circle").count();
      assert.ok(count >= minimum && count <= maximum, `${range} minutes: ${count}`);
      assert.match(await page.locator("#history-list").textContent(), /SIMULATED/);
      assert.match(await page.locator("#change-comparisons").textContent(), /SIMULATED.*before.*after/);
    }
    await page.locator("#history-input").fill("17");
    await page.locator("#history-input").press("Tab");
    assert.equal(await graph.locator("circle").count(), 0);
    assert.match(await page.locator("#audio-history-status").textContent(), /no example/i);
    await page.locator("#history-input").fill("2");
    await page.locator("#history-input").press("Tab");
    assert.ok(await graph.locator("circle").count() >= 118);
    assert.match(await page.locator("#audio-history-status").textContent(), /02 · Snare/);
    await page.locator("#history-pause").click();

    deferComparisons = true;
    await page.locator("#history-source-toggle").click();
    await page.waitForFunction(() => historyRenderedMode === "saved");
    assert.match(await page.locator("#history-list").textContent(), /SAVED_ONLY/);
    for (let attempt = 0; attempt < 50 && !pendingComparison; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(pendingComparison, "a saved comparison response is in flight");
    await page.locator("#history-source-toggle").click();
    assert.match(await page.locator("#history-list").textContent(), /SIMULATED/);
    pendingComparison.end(JSON.stringify([{ change: { observedAt: new Date().toISOString(), channel: 2, field: "SAVED_ONLY" },
      status: "SAVED_ONLY", input: 1, rmsDifferenceDb: 2 }]));
    pendingComparison = null;
    deferComparisons = false;
    await page.waitForTimeout(300);
    assert.doesNotMatch(await panel.textContent(), /SAVED_ONLY|192\.0\.2\.55/);

    await page.locator("#history-pause").click();
    audio = { active: true, captureId: "synthetic-live", deviceName: "Synthetic only", continuityEpoch: 0,
      measurements: [{ peakDbfs: -10, rmsDbfs: -20 }], advice: [], lastError: null };
    await page.waitForFunction(() => audioState?.active === true && !demoCurrent(), null, { timeout: 8000 });
    await page.waitForFunction(() => historyRenderedMode === "saved");
    assert.equal(await page.locator("#history-demo-notice").isVisible(), false);
    assert.doesNotMatch(await page.locator("#history-list").textContent(), /SIMULATED/);
    assert.equal(await page.locator("#history-source-toggle").isVisible(), false);
    audio = { active: false, lastError: null, measurements: [] };
    monitor = { active: true, channels: [], ipAddress: "192.0.2.1",
      startedAt: new Date().toISOString(), lastSuccess: new Date().toISOString(), lastError: null };
    await page.waitForFunction(() => consoleMonitor?.active === true, null, { timeout: 8000 });
    assert.equal(await page.locator("#history-demo-notice").isVisible(), false);
    monitor = { active: false, channels: [], lastError: "Synthetic monitor error" };
    audio = { active: false, lastError: "Synthetic capture error", measurements: [] };
    demoConflict = true;
    await page.waitForFunction(() => demoCurrent() && demoLocalFallback, null, { timeout: 10000 });
    assert.equal(await page.locator("#history-demo-notice").isVisible(), true);
    assert.match(await page.locator("#history-list").textContent(), /SIMULATED/);
    assert.doesNotMatch(await panel.textContent(), /SAVED_ONLY|192\.0\.2\.55/);
    await page.evaluate(() => { audioStateCheckedAt = Date.now() - 3000; renderAdvice(); });
    assert.equal(await page.locator("#history-demo-notice").isVisible(), false);
    assert.doesNotMatch(await page.locator("#history-list").textContent(), /SIMULATED/);
    await page.waitForFunction(() => demoCurrent(), null, { timeout: 8000 });
    audioUnavailable = true;
    await page.waitForFunction(() => audioStateReadFailed && !demoCurrent(), null, { timeout: 8000 });
    assert.equal(await page.locator("#history-demo-notice").isVisible(), false);
    assert.doesNotMatch(await page.locator("#history-list").textContent(), /SIMULATED/);
    assert.ok(requests.every(request => request.method === "GET"));
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    if (pendingComparison) pendingComparison.end("[]");
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
