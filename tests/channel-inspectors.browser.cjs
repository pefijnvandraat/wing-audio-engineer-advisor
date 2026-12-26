const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const test = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

test("inspectors isolate mapped live channels, stale state and historical snapshots", async () => {
  const html = fs.readFileSync("index.html", "utf8"), requests = [];
  const started = new Date(Date.now() - 5000).toISOString();
  let active = true, capture = "synthetic-capture", monitorActive = true, nodeMode = "ok";
  let pending;
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    response.setHeader("Cache-Control", "no-store");
    if (request.method !== "GET") return response.writeHead(405).end();
    if (request.url === "/") { response.setHeader("Content-Type", "text/html"); return response.end(html); }
    response.setHeader("Content-Type", "application/json");
    const now = new Date().toISOString();
    if (request.url === "/api/console/channel-inspector/5") {
      if (nodeMode === "defer") { pending = response; return; }
      if (nodeMode === "missing") return response.writeHead(404).end("{}");
      return response.end(JSON.stringify({ available: true, channel: 5, observedAt: now,
        sends: [{ destination: "Bus 2", enabled: true, levelDb: -7, silence: false, mode: "PRE" }],
        inserts: [{ position: "Pre-insert", enabled: true, slot: "FX2", mode: null }],
        notice: "Monitored node; routing is unverified." }));
    }
    const fields = value => ({ value, retrievedAt: now });
    const fixtures = {
      "/api/healthz": { status: "ready", copilotChat: "enabled" },
      "/api/audio/devices": { supported: true, devices: ["Synthetic ASIO"] },
      "/api/audio/state": { active, deviceName: "Synthetic ASIO", inputChannels: 2, sampleRate: 48000,
        captureId: capture, continuityEpoch: 0, lastError: null, updatedAt: now, measurements: [
          { peakDbfs: -9, rmsDbfs: -21 }, { peakDbfs: -13, rmsDbfs: -25 }
        ], advice: [], adviceEvaluatedAt: now, spectrumEvaluatedAt: now },
      "/api/audio/mappings": { deviceName: "Synthetic ASIO", updatedAt: started, mappings: [
        { input: 1, role: "Channel", consoleChannel: 5, tapPoint: "PRE" },
        { input: 2, role: "FOH Left", consoleChannel: 5, tapPoint: "POST" }
      ] },
      "/api/console/monitor": { active: monitorActive, channels: [5], lastError: null,
        lastSuccess: now, startedAt: started, ipAddress: "192.0.2.1" },
      "/api/console/history": { observations: [{ ipAddress: "192.0.2.1", snapshot: {
        channel: 5, name: "Synthetic Vocal", faderDb: -5, muted: false,
        nameRetrievedAt: now, faderRetrievedAt: now, muteRetrievedAt: now } }],
        processing: [{ ipAddress: "192.0.2.1", snapshot: { channel: 5,
          inputGroup: fields("LCL"), inputIndex: fields(5), eqEnabled: fields(true), eqModel: fields("STD"),
          dynamicsEnabled: fields(false), dynamicsModel: fields("COMP") } }], changes: [] },
      "/api/advice/history": { status: {}, reviewVersion: 2, entries: [] },
      "/api/audio/history?limit=360": { status: {}, entries: [] },
      "/api/snapshot": { snapshot: null, comparisons: [] },
      "/api/advisor/settings": { peakThresholds: { warningDbfs: -6, criticalDbfs: -3 } },
      "/api/change-comparisons": [], "/api/demo/advice": { advice: [] }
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
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const errors = [];
    context.on("page", child => child.on("pageerror", error => errors.push(error.message)));
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => freshAudio() && inspectorMonitorFresh(5));
    assert.equal(await page.locator("#wing-ip").inputValue(), "192.0.2.1");
    assert.equal(await page.evaluate(() => freshWingName(5)), "Synthetic Vocal");
    await page.locator("#open-settings").click();
    await page.locator("#wing-ip").fill("192.0.2.9");
    await page.waitForResponse(response => response.url().endsWith("/api/console/monitor"));
    assert.equal(await page.locator("#wing-ip").inputValue(), "192.0.2.9");
    assert.equal(await page.evaluate(() => freshWingName(5)), null);
    await page.locator("#wing-ip").fill("192.0.2.1");
    await page.locator("#close-settings").click();
    assert.equal(await page.evaluate(() => freshWingName(5)), "Synthetic Vocal");
    const rows = page.locator("#channels .channel");
    async function open(index, title) {
      await rows.nth(index).locator(".channel-select").click({ button: "right" });
      return (await Promise.all([page.waitForEvent("popup"), page.getByRole("menuitem", { name: title }).click()]))[0];
    }
    const properties = await open(0, "Properties");
    const routing = await open(0, "Routing");
    const effects = await open(0, "Effects");
    const sends = await open(0, "Sends on Fader");
    await sends.getByLabel("Send destination").waitFor();
    assert.match(await properties.locator("pre").textContent(), /Synthetic Vocal.*-9.0 dBFS.*-5.0 dB/s);
    await routing.getByRole("list", { name: "Route details" }).getByText(/Bus 2: on/).waitFor();
    assert.match(await routing.getByRole("list", { name: "Route details" }).textContent(), /LCL \/ 5.*Bus 2: on.*-7.0 dB.*PRE/s);
    assert.ok(await page.evaluate(() => [...inspectorWindows.values()].find(item => item.kind === "routing").routing.graph?.nodes().length));
    const position = await page.evaluate(() => [...inspectorWindows.values()].find(item => item.kind === "routing")
      .routing.graph.getElementById("channel").renderedPosition());
    const graphBox = await routing.locator(".routing-graph").boundingBox();
    await routing.mouse.move(graphBox.x + position.x, graphBox.y + position.y);
    const tip = routing.locator(".routing-tooltip");
    await tip.waitFor({ state: "visible" });
    assert.match(await tip.textContent(), /Synthetic Vocal.*Monitored values shown only when fresh.*Fader: -5\.0 dB.*Mute: off.*LCL 5/s);
    await page.evaluate(() => {
      const observation = consoleObservations.find(item => item.snapshot?.channel === 5).snapshot;
      observation.faderRetrievedAt = observation.muteRetrievedAt = "2000-01-01T00:00:00Z";
      updateInspectorWindows();
    });
    assert.doesNotMatch(await tip.textContent(), /Fader:|Mute:/, "stale monitored fields are removed from the tooltip");
    assert.match(await effects.locator("pre").textContent(), /EQ: on.*Dynamics: off.*FX2/s);
    assert.match(await sends.locator("p").last().textContent(), /Bus 2.*-7.0 dB.*PRE/);
    const mix = await open(1, "Routing");
    assert.match(await mix.locator("[role=status]").textContent(), /no verified WING channel mapping/);
    assert.doesNotMatch(await mix.getByRole("list", { name: "Route details" }).textContent(), /LCL|Bus 2/);
    assert.ok(requests.every(request => request.url !== "/api/console/channel-inspector/2"));
    await page.evaluate(() => {
      importedSnapshot = { rawDocument: { ae_data: { ch: { 5: {
        send: { 2: { on: true, lvl: -11, mode: "POST" } }
      } }, bus: { 2: { fdr: -3, mute: false } } } } };
      updateInspectorWindows();
    });
    await routing.getByRole("button", { name: "Show historical snapshot" }).click();
    assert.equal(await tip.isVisible(), false, "changing to historical data hides the old tooltip");
    assert.match(await routing.locator("[role=status]").textContent(), /HISTORICAL snapshot/);
    assert.match(await routing.getByRole("list", { name: "Route details" }).textContent(), /Bus 2: on.*-11.0 dB.*POST.*historical/);
    assert.doesNotMatch(await routing.getByRole("list", { name: "Route details" }).textContent(), /LCL|PRE|Synthetic Vocal/);
    const savedBus = await page.evaluate(() => [...inspectorWindows.values()].find(item => item.kind === "routing")
      .routing.graph.getElementById("destination:Bus 2").renderedPosition());
    await routing.mouse.move(graphBox.x + savedBus.x, graphBox.y + savedBus.y);
    await tip.waitFor({ state: "visible" });
    assert.match(await tip.textContent(), /Bus 2.*Saved snapshot.*Mute: off.*Saved fader value: -3.*Connected route: WING channel 05.*-11\.0 dB.*POST.*not destination fader/s);
    await routing.getByRole("button", { name: "Show monitored routing" }).click();
    assert.match(await routing.getByRole("list", { name: "Route details" }).textContent(), /LCL.*-7.0 dB.*PRE/s);
    assert.doesNotMatch(await routing.getByRole("list", { name: "Route details" }).textContent(), /-11.0/);
    await page.evaluate(() => { importedSnapshot = null; updateInspectorWindows(); });
    nodeMode = "missing";
    await page.evaluate(() => { inspectorCache.clear(); refreshInspectorCache(); });
    await sends.getByText("Live send and insert details need the updated companion service.").waitFor();
    nodeMode = "defer";
    await page.evaluate(() => { inspectorCache.clear(); refreshInspectorCache(); });
    for (let attempt = 0; attempt < 30 && !pending; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(pending, "a synthetic node response is held in flight");
    monitorActive = false;
    await page.waitForFunction(() => consoleMonitor?.active === false, null, { timeout: 8000 });
    pending.end(JSON.stringify({ available: true, channel: 5, observedAt: new Date().toISOString(),
      sends: [{ destination: "Bus 9", enabled: true, levelDb: -1, mode: "PRE" }], inserts: [] }));
    pending = null;
    await sends.getByText("No fresh monitored sends or historical snapshot sends are available.").waitFor();
    assert.doesNotMatch(await sends.locator("body").textContent(), /Bus 9/);
    assert.doesNotMatch(await effects.locator("pre").textContent(), /FX2/);
    await page.evaluate(() => {
      importedSnapshot = { rawDocument: { ae_data: { ch: { 5: {
        send: { 2: { on: true, lvl: -11, mode: "POST" } }
      } } } } };
      updateInspectorWindows();
    });
    assert.match(await sends.locator("pre").textContent(), /HISTORICAL snapshot sends/);
    assert.match(await sends.locator("p").last().textContent(), /-11.0 dB.*POST/);
    capture = "replacement-capture";
    await properties.getByText(/Source changed or is unavailable/).waitFor({ timeout: 5000 });
    assert.equal(await properties.locator("pre").textContent(), "");
    assert.ok(requests.every(request => request.method === "GET"));
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    if (pending) pending.end("{}");
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
