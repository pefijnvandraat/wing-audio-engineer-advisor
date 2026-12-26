const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

test("normal capture-off demo provides interactive alerts without touching live history", async () => {
  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "wing-demo-test-"));
  let demo;
  try {
    execFileSync("dotnet", ["build", "tests\\ProtocolTests\\ProtocolTests.csproj", "--no-restore", "--nologo", `-p:OutDir=${buildDir}\\`], { encoding: "utf8" });
    const output = execFileSync("dotnet", [path.join(buildDir, "ProtocolTests.dll"), "--print-demo-json"], { encoding: "utf8" });
    demo = JSON.parse(output.trim().split(/\r?\n/).at(-1));
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
  assert.ok(demo.advice.some(item => item.kind === "PEAK" && item.input === 2 && /samples near full scale/.test(item.evidence)));
  const html = fs.readFileSync("index.html", "utf8");
  const baseline = html
    .replace(".channels { display: grid; align-content: start; gap: 3px;", ".channels { display: grid; gap: 7px;")
    .replace(/padding: 3px 6px;\s+border: 1px solid transparent;/, "padding: 8px;\n      border: 1px solid transparent;");
  assert.notEqual(baseline, html);
  let audio = { active: false, lastError: null, measurements: [] };
  let monitor = { active: false, lastError: null, channels: [] };
  let demoMode = "ok", deferred = null;
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    if (request.method !== "GET") return response.writeHead(405).end();
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/" || request.url === "/baseline") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      return response.end(request.url === "/baseline" ? baseline : html);
    }
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/api/demo/advice") {
      if (demoMode === "defer") { deferred = response; return; }
      if (demoMode === "fail") return response.writeHead(503).end("{}");
      if (demoMode === "conflict") return response.writeHead(409).end(JSON.stringify({ error: "Demo advice is unavailable while capture is active or has failed." }));
      return response.end(JSON.stringify(demo));
    }
    const fixtures = {
      "/api/healthz": { status: "ready", copilotChat: "enabled" },
      "/api/audio/devices": { supported: true, devices: [] },
      "/api/audio/state": audio,
      "/api/audio/mappings": { deviceName: "", mappings: [] },
      "/api/console/monitor": monitor,
      "/api/console/history": { observations: [], processing: [], changes: [] },
      "/api/advice/history": { status: { lastError: null }, reviewVersion: 2, entries: [] },
      "/api/audio/history?limit=360": { status: {}, entries: [] },
      "/api/snapshot": { snapshot: null, comparisons: [] },
      "/api/advisor/settings": { peakThresholds: { warningDbfs: -6, criticalDbfs: -3 } },
      "/api/change-comparisons": []
    };
    response.writeHead(request.url in fixtures ? 200 : 404);
    response.end(JSON.stringify(fixtures[request.url] || {}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--disable-popup-blocking"],
      executablePath: process.env.BROWSER_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" });
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const errors = [];
    context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
    async function layoutMetrics(page) {
      return page.locator("#channels").evaluate(container => {
        const bounds = container.getBoundingClientRect();
        const rows = [...container.querySelectorAll(".channel")];
        return { rowHeight: rows[0].getBoundingClientRect().height,
          visible: rows.filter(row => {
            const r = row.getBoundingClientRect();
            return r.top >= Math.max(bounds.top, 0) && r.bottom <= Math.min(bounds.bottom, innerHeight);
          }).length };
      });
    }
    const oldPage = await context.newPage();
    await oldPage.goto(`${origin}/baseline`);
    await oldPage.locator("#channels .channel").first().getByRole("button", { name: /Possible feedback/ }).waitFor();
    const before = await layoutMetrics(oldPage);
    await oldPage.close();
    const page = await context.newPage();
    await page.goto(origin);
    await page.locator("#open-settings").click();
    const wingIp = page.locator("#wing-ip");
    assert.equal(await wingIp.inputValue(), "");
    await wingIp.fill("10.20.30.40");
    await page.waitForResponse(response => response.url().endsWith("/api/console/monitor"));
    assert.equal(await wingIp.inputValue(), "10.20.30.40");
    await wingIp.fill("");
    await page.waitForResponse(response => response.url().endsWith("/api/console/monitor"));
    assert.equal(await wingIp.inputValue(), "");
    await page.locator("#close-settings").click();
    const [initialAdvice] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-advice").click()]);
    let advice = initialAdvice;
    await page.locator("#channels .channel").first().getByRole("button", { name: /Possible feedback/ }).waitFor();
    const after = await layoutMetrics(page);
    assert.ok(after.rowHeight < before.rowHeight && after.visible > before.visible, `${JSON.stringify({before, after})}`);
    console.log(`Demo layout: row ${before.rowHeight}px -> ${after.rowHeight}px; fully visible channels ${before.visible} -> ${after.visible} at 1600x1000.`);
    assert.equal(await page.locator("#selected-panel").isVisible(), false);
    const rows = page.locator("#channels .channel");
    assert.equal(await rows.count(), 16);
    await advice.locator("#advice-critical .advice-item").first().waitFor();
    const displayedCards = advice.locator("#advice-critical .advice-item, #advice-normal .advice-item");
    const demoIcons = await displayedCards.locator(".advice-icon").evaluateAll(icons => icons.map(icon => icon.dataset.issueIcon));
    for (const kind of ["clipping", "feedback", "peak", "tone", "dense"]) assert.ok(demoIcons.includes(kind), kind);
    const demoTitles = await displayedCards.locator("strong > span:last-child").allTextContents();
    assert.ok(demoTitles.some(title => /^01 · Kick — Act now · Growing tone; possible feedback/.test(title)));
    assert.ok(demoTitles.some(title => /^02 · Snare — Act now · High signal level; clipping not confirmed/.test(title)));
    const firstEvidence = displayedCards.first().locator(":scope > div").first().locator(":scope > div").nth(0);
    const firstAction = displayedCards.first().locator(":scope > div").first().locator(":scope > div").nth(1);
    const evidenceBox = await firstEvidence.boundingBox(), actionBox = await firstAction.boundingBox();
    assert.ok(actionBox.y >= evidenceBox.y + evidenceBox.height, "action starts below evidence");
    if (process.env.ADVICE_ICONS_SCREENSHOT) await advice.screenshot({ path: process.env.ADVICE_ICONS_SCREENSHOT, fullPage: true });
    await page.evaluate(() => {
      const observedAt = new Date().toISOString();
      const extra = [
        { kind: "LOW_FREQUENCY", input: 6, severity: "HIGH" },
        { kind: "SPECTRAL_OVERLAP", input: 7, relatedInput: 8, severity: "HIGH" }
      ].map(item => ({ ...item, observedAt, evidence: "Synthetic only.", message: "Synthetic example.",
        suggestedAction: "Inspect this input.", source: "SIMULATED" }));
      const existing = [...adviceChecklist.items.values()].map(item => ({ ...item.advice, observedAt }));
      adviceChecklist.observe({ active: true, captureId: "demo-only", continuityEpoch: 0, updatedAt: observedAt,
        adviceEvaluatedAt: observedAt, spectrumEvaluatedAt: observedAt, advice: [...existing, ...extra] }, Date.now());
      for (const item of adviceChecklist.items.values()) if (!AdviceChecklist.critical(item.advice))
        item.qualified = item.currentQualified = true;
      renderAdvice(true);
    });
    assert.equal(await advice.locator('.advice-icon[data-issue-icon="low"]').count(), 1);
    assert.equal(await advice.locator('.advice-icon[data-issue-icon="overlap"]').count(), 1);
    assert.match(await advice.locator('.advice-icon[data-issue-icon="overlap"]').locator("..").textContent(),
      /07 · Overhead R and 08 · Bass Guitar —/);
    await page.evaluate(() => {
      for (const [key, item] of adviceChecklist.items)
        if (item.advice.kind === "LOW_FREQUENCY" || item.advice.kind === "SPECTRAL_OVERLAP") adviceChecklist.items.delete(key);
      renderAdvice(true);
    });
    assert.equal(await page.locator('[data-view="foh"], [data-view="stream"], [data-view="combined"], [data-view="console"], #engineering-view').count(), 0);
    await page.waitForFunction(() => /SIMULATED.*Stream vs FOH/.test(document.getElementById("mix-comparison").textContent));
    const inspectorViews = [];
    for (const [index, title] of ["Properties", "Routing", "Effects", "Sends on Fader"].entries()) {
      await rows.first().locator(".channel-select").click({ button: "right" });
      if (index === 0 && process.env.MENU_SCREENSHOT) await page.screenshot({ path: process.env.MENU_SCREENSHOT });
      const [inspector] = await Promise.all([page.waitForEvent("popup"), page.getByRole("menuitem", { name: title }).click()]);
      inspectorViews.push(inspector);
      assert.match(await inspector.locator("[role=status]").textContent(), /SIMULATED DEMO ONLY/);
      assert.equal(await page.locator("#selected-panel").isVisible(), false, "inspectors never select a channel");
    }
    assert.match(await inspectorViews[0].locator("pre").textContent(), /Kick.*Simulated peak/s);
    assert.match(await inspectorViews[1].getByRole("list", { name: "Route details" }).textContent(), /Main 1.*Main 3/s);
    assert.match(await inspectorViews[2].locator("pre").textContent(), /EQ:.*Dynamics:.*FX1/s);
    const sendsWindow = inspectorViews[3];
    await sendsWindow.getByLabel("Send destination").selectOption("Bus 1");
    assert.match(await sendsWindow.locator("p").last().textContent(), /Bus 1.*PRE.*Read-only/);
    assert.equal(await sendsWindow.getByLabel("Read-only send level in dB").isDisabled(), true);
    if (process.env.INSPECTOR_SCREENSHOT) await sendsWindow.screenshot({ path: process.env.INSPECTOR_SCREENSHOT });
    await rows.first().locator(".channel-select").focus();
    await page.keyboard.press("Shift+F10");
    assert.equal(await page.getByRole("menu").isVisible(), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("menu").count(), 0);
    await rows.first().locator(".channel-select").click({ button: "right" });
    const previousWindowCount = context.pages().length;
    await page.getByRole("menuitem", { name: "Properties" }).click();
    assert.equal(context.pages().length, previousWindowCount, "matching inspector window is reused");
    assert.equal(await page.locator("#selected-panel").isVisible(), false);
    await page.evaluate(() => { window.savedOpen = window.open; window.open = () => null; });
    await rows.nth(1).locator(".channel-select").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Properties" }).click();
    assert.match(await page.locator("#layout-status").textContent(), /Pop-up blocked/);
    await page.evaluate(() => { window.open = window.savedOpen; });
    for (const [index, level] of [[0, "critical"], [1, "critical"], [2, "high"], [3, "medium"], [4, "low"]]) {
      const badge = rows.nth(index).locator(`.${level}`);
      assert.equal(await badge.textContent(), "1");
      await badge.click();
      const cards = advice.locator("#advice-critical .advice-item, #advice-normal .advice-item");
      assert.equal(await cards.count(), 1, `filtered demo input ${index + 1}, ${level}`);
      assert.match(await cards.first().textContent(), /SIMULATED example/);
      assert.match(await advice.locator("#advice-filter-status").textContent(), new RegExp(`demo input ${index + 1}`));
      assert.equal(await page.locator("#selected-panel").isVisible(), false);
    }
    await page.waitForTimeout(1200);
    for (const [index, level] of [[0, "critical"], [1, "critical"], [2, "high"], [3, "medium"], [4, "low"]])
      assert.equal(await rows.nth(index).locator(`.${level}`).textContent(), "1");
    await advice.locator("#advice-level-medium").click();
    assert.equal(await advice.locator("#advice-normal .advice-item").count(), 1);
    await advice.locator("#advice-level-all").click();
    if (process.env.DEMO_SCREENSHOT) await page.screenshot({ path: process.env.DEMO_SCREENSHOT });
    await rows.nth(0).getByRole("button", { name: /Possible feedback/ }).click();
    assert.match(await advice.locator("#advice-critical").textContent(), /possible feedback/i);
    await rows.nth(1).getByRole("button", { name: /Clipping risk/ }).click();
    assert.match(await advice.locator("#advice-critical").textContent(), /samples near full scale/i);
    const card = advice.locator("#advice-critical .advice-item").first();
    await card.getByRole("button", { name: "Monitor", exact: true }).click();
    assert.match(await card.textContent(), /Demo only.*not saved to live history/i);
    await card.getByRole("button", { name: "Unpin", exact: true }).click();
    await card.getByRole("button", { name: "Acknowledge", exact: true }).click();
    assert.match(await card.textContent(), /Acknowledged/);
    await advice.locator("#advice-pause").click();
    await rows.nth(0).getByRole("button", { name: /Possible feedback/ }).click();
    assert.equal(await advice.locator("#advice-critical .advice-item").count(), 1);
    await rows.nth(1).getByRole("button", { name: /Clipping risk/ }).click();
    assert.match(await advice.locator("#advice-critical").textContent(), /samples near full scale/i);
    assert.equal(await page.locator("#selected-panel").isVisible(), false);
    await advice.locator("#advice-pause").click();
    await advice.locator('[data-pop-panel="advice-panel"]').evaluate(button => button.click()).catch(error => {
      if (!advice.isClosed()) throw error;
    });
    assert.equal(await page.locator("#advice-panel").isVisible(), false);
    const [channelWindow] = await Promise.all([page.waitForEvent("popup"), page.locator('[data-pop-panel="channels-panel"]').click()]);
    await channelWindow.setViewportSize({ width: 320, height: 900 });
    const narrowButton = channelWindow.locator("#channels .channel").first().getByRole("button", { name: /Possible feedback/ });
    const narrowBounds = await narrowButton.boundingBox();
    assert.ok(narrowBounds.width >= 26 && narrowBounds.height >= 26 && narrowBounds.x >= 0 && narrowBounds.x + narrowBounds.width <= 320);
    await channelWindow.locator("#channels .channel").first().locator(".channel-select").click({ button: "right", position: { x: 5, y: 5 } });
    const menuBounds = await channelWindow.getByRole("menu").boundingBox();
    assert.ok(menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= 320, "menu stays inside the detached overview");
    await channelWindow.keyboard.press("Escape");
    const detachedRows = channelWindow.locator("#channels .channel");
    await detachedRows.nth(3).locator(".channel-select").click();
    const detachedInspectors = [];
    for (const [index, title] of ["Properties", "Routing", "Effects", "Sends on Fader"].entries()) {
      await detachedRows.nth(1).locator(".channel-select").click({ button: "right" });
      if (index === 0 && process.env.DETACHED_MENU_SCREENSHOT)
        await channelWindow.screenshot({ path: process.env.DETACHED_MENU_SCREENSHOT });
      const [inspector] = await Promise.all([
        context.waitForEvent("page", { timeout: 5000 }),
        channelWindow.getByRole("menuitem", { name: title }).click()
      ]);
      detachedInspectors.push(inspector);
      assert.ok(await inspector.opener() === channelWindow, "inspector opens from the window receiving the user's click");
      await inspector.locator("[role=status]").getByText(/SIMULATED DEMO ONLY/).waitFor();
      assert.match(await inspector.locator("h1").textContent(), /input 2/);
      if (title === "Routing")
        assert.match(await inspector.getByRole("list", { name: "Route details" }).textContent(), /Snare.*Main 1/s);
      else assert.match(await inspector.locator("pre").textContent(), /Snare|Main 1|EQ:|sends/i);
      assert.match(await page.locator("#selected-title").textContent(), /Tom 1/);
    }
    if (process.env.DETACHED_INSPECTOR_SCREENSHOT)
      await detachedInspectors[3].screenshot({ path: process.env.DETACHED_INSPECTOR_SCREENSHOT });
    await detachedInspectors[3].getByLabel("Send destination").selectOption("Bus 1");
    assert.match(await detachedInspectors[3].locator("p").last().textContent(), /Bus 1.*Read-only/);
    await detachedRows.nth(1).locator(".channel-select").focus();
    await channelWindow.keyboard.press("Shift+F10");
    const openCount = context.pages().length;
    await channelWindow.getByRole("menuitem", { name: "Properties" }).click();
    assert.equal(context.pages().length, openCount, "keyboard menu reuses the matching inspector");
    await detachedInspectors[0].close();
    await detachedRows.nth(1).locator(".channel-select").focus();
    await channelWindow.keyboard.press("Shift+F10");
    const [reopened] = await Promise.all([
      context.waitForEvent("page", { timeout: 5000 }),
      channelWindow.keyboard.press("Enter")
    ]);
    assert.ok(await reopened.opener() === channelWindow);
    assert.match(await reopened.locator("pre").textContent(), /Snare/);
    await reopened.close();
    await channelWindow.evaluate(() => { window.savedOpen = window.open; window.open = () => null; });
    await detachedRows.nth(4).locator(".channel-select").click({ button: "right" });
    await channelWindow.getByRole("menuitem", { name: "Properties" }).click();
    assert.match(await channelWindow.locator("#channel-inspector-status").textContent(), /Pop-up blocked/);
    await channelWindow.evaluate(() => { window.open = window.savedOpen; });
    for (const inspector of detachedInspectors.slice(0, 3)) await inspector.close();
    [advice] = await Promise.all([page.waitForEvent("popup"), narrowButton.click()]);
    assert.equal(await advice.locator("#advice-critical .advice-item").count(), 1);
    await channelWindow.locator('[data-pop-panel="channels-panel"]').click().catch(error => {
      if (!channelWindow.isClosed()) throw error;
    });
    assert.equal(detachedInspectors[3].isClosed(), false, "returning the overview keeps the inspector open");
    await detachedInspectors[3].getByLabel("Send destination").selectOption("Main 1");
    assert.match(await detachedInspectors[3].locator("p").last().textContent(), /Main 1.*Read-only/);
    await detachedInspectors[3].close();
    await advice.locator("#advice-clear-filter").click();
    await rows.nth(1).locator(".channel-select").click();
    await page.waitForFunction(() => document.getElementById("peak").textContent === "0.0 dBFS");
    assert.equal(await page.locator("#peak").textContent(), "0.0 dBFS");
    assert.match(await page.locator("#signal-status").textContent(), /SIMULATED/);

    audio = { active: false, lastError: "Synthetic capture error", measurements: [] };
    monitor = { active: false, lastError: "Synthetic monitor error", channels: [] };
    demoMode = "conflict";
    await page.waitForFunction(() => audioState?.lastError === "Synthetic capture error" && consoleMonitor?.lastError === "Synthetic monitor error", null, { timeout: 8000 });
    await rows.nth(0).getByRole("button", { name: /Possible feedback/ }).waitFor({ timeout: 3000 });
    await page.waitForFunction(() => demoLocalFallback, null, { timeout: 4000 });
    await page.reload();
    [advice] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-advice").click()]);
    await page.waitForFunction(() => demoLocalFallback, null, { timeout: 8000 });
    await page.waitForFunction(() => /SIMULATED.*Stream vs FOH/.test(document.getElementById("mix-comparison").textContent));
    for (const [index, level] of [[0, "critical"], [1, "critical"], [2, "high"], [3, "medium"], [4, "low"]])
      assert.equal(await rows.nth(index).locator(`.${level}`).textContent(), "1");
    assert.equal(await rows.nth(0).getByRole("button", { name: /Possible feedback/ }).isVisible(), true);
    assert.equal(await rows.nth(1).getByRole("button", { name: /Clipping risk/ }).isVisible(), true);
    assert.match(await page.locator("#audio-state-pill").textContent(), /error/i);
    assert.match(await page.locator("#console-state").textContent(), /error/i);
    if (process.env.ERROR_DEMO_SCREENSHOT) await page.screenshot({ path: process.env.ERROR_DEMO_SCREENSHOT });
    await rows.nth(2).locator(".high").click();
    assert.match(await advice.locator("#advice-filter-status").textContent(), /high.*demo input 3/i);
    assert.equal(await advice.locator("#advice-filter-status").evaluate(node => getComputedStyle(node).clip), "rect(0px, 0px, 0px, 0px)");
    assert.equal(await advice.locator("#advice-status").isVisible(), false);
    await advice.locator("#advice-mode").selectOption("5000");
    assert.equal(await advice.locator("#advice-preference-status").isVisible(), false);
    await advice.locator("#advice-pause").click();
    assert.equal(await advice.locator("#advice-status").isVisible(), false);
    await advice.locator("#advice-pause").click();
    assert.equal(await advice.getByText(/Urgent alerts always update immediately/).count(), 0);
    if (process.env.ADVICE_SCREENSHOT) await advice.screenshot({ path: process.env.ADVICE_SCREENSHOT });
    await page.locator("#open-settings").click();
    assert.equal(await page.locator("#capture-message").textContent(), "Synthetic capture error");
    assert.match(await page.locator("#monitor-message").textContent(), /Synthetic monitor error/);
    await page.locator("#close-settings").click();
    await rows.nth(1).getByRole("button", { name: /Clipping risk/ }).click();
    assert.equal(await advice.locator("#advice-critical .advice-item").count(), 1);
    await advice.locator("#advice-critical .advice-item").first().getByRole("button", { name: "Monitor", exact: true }).click();
    assert.match(await advice.locator("#advice-critical").textContent(), /not saved to live history/i);
    await advice.locator("#advice-clear-filter").click();
    const staleIcons = await page.evaluate(() => {
      monitorStateCheckedAt = Date.now() - 13000;
      renderAdvice(); renderChannels();
      return [...document.querySelectorAll("#channels .signal-icon")].filter(button => !button.hidden).length;
    });
    assert.equal(staleIcons, 0, "stale monitoring state cannot show demo alerts");
    await page.evaluate(() => refreshMonitoring());
    await rows.nth(0).getByRole("button", { name: /Possible feedback/ }).waitFor({ timeout: 5000 });
    demoMode = "fail";
    await advice.getByText("Demo advice is unavailable.").waitFor();
    assert.equal(await rows.nth(0).locator(".critical").isVisible(), false, "unexpected failures cannot create a fallback");
    audio = { active: false, lastError: null, measurements: [] };
    monitor = { active: false, lastError: null, channels: [] };
    demoMode = "ok";
    await rows.nth(0).getByRole("button", { name: /Possible feedback/ }).waitFor({ timeout: 10000 });

    demoMode = "conflict";
    await advice.getByText("Demo advice is unavailable.").waitFor();
    assert.equal(await rows.nth(0).locator(".critical").isVisible(), false, "an unexplained conflict cannot create a fallback");
    demoMode = "ok";
    await rows.nth(0).getByRole("button", { name: /Possible feedback/ }).waitFor();
    demoMode = "fail";
    await advice.getByText("Demo advice is unavailable.").waitFor();
    assert.equal(await rows.nth(0).locator(".critical").isVisible(), false);
    demoMode = "ok";
    await rows.nth(0).getByRole("button", { name: /Possible feedback/ }).waitFor();
    demoMode = "defer";
    for (let i = 0; i < 30 && !deferred; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(deferred, "a delayed demo request is in flight");
    audio = { active: true, deviceName: "Synthetic only", inputChannels: 1, measurements: [{ peakDbfs: -20, rmsDbfs: -30 }],
      updatedAt: new Date(0).toISOString(), lastError: null, bufferFrames: 256, overruns: 0 };
    await page.getByText(/ASIO ACTIVE · WAITING FOR FRESH DATA/).waitFor();
    deferred.end(JSON.stringify(demo)); deferred = null; demoMode = "ok";
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#channels .signal-icon:visible").count(), 0);
    assert.doesNotMatch(await advice.locator("#advice-feed").textContent(), /SIMULATED example/);
    assert.doesNotMatch(await page.locator("#mix-comparison").textContent(), /SIMULATED/);
    audio = { active: false, lastError: null, measurements: [] };
    await page.locator("#channels .channel").first().getByRole("button", { name: /Possible feedback/ }).waitFor();
    monitor = { active: true, channels: [1], lastError: null, lastSuccess: new Date().toISOString(), startedAt: new Date().toISOString(), ipAddress: "127.0.0.2" };
    await page.getByText("WING CHANNEL NAMES · AUDIO CAPTURE OFF").waitFor({ timeout: 10000 });
    assert.equal(await page.locator("#channels .signal-icon:visible").count(), 0);
    assert.doesNotMatch(await advice.locator("#advice-feed").textContent(), /SIMULATED example/);
    assert.ok(requests.every(request => request.method === "GET"), "demo actions never write live data");
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    if (deferred) deferred.end("{}");
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
