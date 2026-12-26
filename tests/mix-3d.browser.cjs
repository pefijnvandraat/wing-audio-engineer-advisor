const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

test("3D Mix uses synthetic demo and fresh mapped inputs without mixing sources", async () => {
  const servedBase = process.env.MIX_SERVE_BASE;
  const servedFile = async name => {
    const response = await fetch(new URL(name, servedBase));
    assert.equal(response.status, 200, `served asset ${name}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const html = servedBase
    ? await servedFile(process.env.MIX_SERVE_PAGE || "index.html")
    : fs.readFileSync(process.env.MIX_HTML || "index.html");
  const bundle = servedBase ? await servedFile("mix-visuals/wing-original-visuals.js")
    : fs.readFileSync("mix-visuals\\dist\\wing-original-visuals.js");
  const styles = servedBase ? await servedFile("mix-visuals/music-universe-3d-frontend.css")
    : fs.readFileSync("mix-visuals\\dist\\music-universe-3d-frontend.css");
  let mode = "demo", epoch = 0, holdSpectrum = false, releaseSpectrum, spectrumStarted;
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    if (request.method !== "GET") return response.writeHead(405).end();
    if (request.url === "/") return response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
    if (request.url === "/mix-visuals/wing-original-visuals.js")
      return response.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle);
    if (request.url === "/mix-visuals/music-universe-3d-frontend.css")
      return response.writeHead(200, { "Content-Type": "text/css" }).end(styles);
    const now = new Date(), timestamp = new Date(now.getTime() - (mode === "stale" ? 10000 : 0)).toISOString();
    const active = mode !== "demo";
    const roles = [
      { input: 1, role: "Channel", consoleChannel: 1, instrumentRole: "Kick", tapPoint: "" },
      { input: 2, role: "Channel", consoleChannel: 2, instrumentRole: "Lead Vocal", tapPoint: "" },
      { input: 33, role: "FOH Left", tapPoint: "" }, { input: 34, role: "FOH Right", tapPoint: "" },
      { input: 37, role: "Stream Left", tapPoint: "" }, { input: 38, role: "Stream Right", tapPoint: "" }
    ];
    const fixtures = {
      "/api/healthz": { status: "ready", copilotChat: "enabled" },
      "/api/audio/devices": { supported: true, devices: [] },
      "/api/audio/state": { active, deviceName: active ? "Synthetic" : null, inputChannels: active ? 48 : 0,
        sampleRate: 48000, bufferFrames: 256, lastError: null, updatedAt: timestamp, captureId: active ? "synthetic-capture" : null,
        continuityEpoch: epoch, continuityPending: false,
        measurements: active ? Array.from({ length: 48 }, (_, index) => ({ rmsDbfs: -22 + index % 5, peakDbfs: -8 })) : [],
        advice: [], adviceEvaluatedAt: timestamp, spectrumEvaluatedAt: timestamp },
      "/api/audio/mappings": { deviceName: "Synthetic", revision: "synthetic-map", updatedAt: new Date(now.getTime() - 60000).toISOString(), mappings: roles },
      "/api/console/monitor": { active: false, channels: [], lastError: null },
      "/api/console/history": { observations: [], processing: [], changes: [] },
      "/api/advice/history": { status: {}, reviewVersion: 2, entries: [] },
      "/api/audio/history?limit=360": { status: {}, entries: [] },
      "/api/snapshot": { snapshot: null, comparisons: [] },
      "/api/advisor/settings": { peakThresholds: { warningDbfs: -6, criticalDbfs: -3 } },
      "/api/change-comparisons": [], "/api/demo/advice": { advice: [] }
    };
    const match = /^\/api\/audio\/spectrum\/(\d+)$/.exec(request.url);
    if (match) fixtures[request.url] = { input: Number(match[1]), sampleRate: 48000, capturedAt: timestamp,
      bins: Array.from({ length: 2049 }, (_, i) => ({ frequencyHz: i * 48000 / 4096, levelDbfs: -70 + 25 * Math.sin(i / 37) })) };
    if (match && match[1] === "37" && holdSpectrum) {
      holdSpectrum = false;
      const saved = fixtures[request.url];
      releaseSpectrum = () => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(saved));
      spectrumStarted();
      return;
    }
    response.writeHead(request.url in fixtures ? 200 : 404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(fixtures[request.url] || {}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true,
      executablePath: process.env.BROWSER_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      ignoreDefaultArgs: ["--disable-popup-blocking"] });
    const context = await browser.newContext({ viewport: { width: 1200, height: 820 } });
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const errors = [];
    context.on("page", child => child.on("pageerror", error => errors.push(error.message)));
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => demoCurrent());
    if (["toolbar-before", "toolbar-after"].includes(process.env.MIX_LAYOUT_ONLY)) {
      await page.locator("#view-navigation").screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, `navigation-${process.env.MIX_LAYOUT_ONLY.slice(8)}.png`) });
      if (process.env.MIX_LAYOUT_ONLY === "toolbar-after") {
        assert.equal(await page.locator('[data-view="foh"], [data-view="stream"], [data-view="combined"], [data-view="console"], #engineering-view').count(), 0);
        assert.ok(await page.getByRole("button", { name: "Dashboard", exact: true }).isVisible());
        await page.locator("#open-settings").click();
        for (const id of ["asio-settings", "console-settings", "mapping-settings"])
          assert.ok(await page.locator(`#${id}`).isVisible(), `${id} remains available`);
        await page.getByRole("button", { name: "Return to dashboard", exact: true }).click();
        assert.ok(await page.locator("#channels").isVisible());
        assert.ok(await page.getByRole("button", { name: "Wing Routing Viewer", exact: true }).isVisible());
        assert.ok(await page.getByRole("button", { name: "3D Mix", exact: true }).isVisible());
        assert.deepEqual(errors, []);
      }
      return;
    }
    if (process.env.MIX_EXPECT_FIT) {
      const viewerButton = page.getByRole("button", { name: "Wing Routing Viewer", exact: true });
      assert.equal(await viewerButton.count(), 1);
      if (process.env.MIX_SCREENSHOT_DIR)
        await viewerButton.screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, "wing-routing-viewer-button.png") });
      const [viewer] = await Promise.all([page.waitForEvent("popup"), viewerButton.click()]);
      assert.equal(await viewer.title(), "Offline WING snapshot · saved routing (historical) - WING Advisor");
      assert.ok(await viewer.locator("#snapshot-file").isVisible(), "same offline viewer opens");
      await viewer.close();
    }
    const selectedBefore = await page.locator("#selected-title").textContent();
    const [mix] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-3d-mix").click()]);
    await mix.setViewportSize(process.env.MIX_LAYOUT_ONLY === "small" ? { width: 420, height: 400 } :
      process.env.MIX_LAYOUT_ONLY === "restored" ? { width: 700, height: 720 } :
      process.env.MIX_LAYOUT_ONLY ? { width: 2254, height: 1453 } : { width: 1200, height: 820 });
    await mix.locator("#mix-source").getByText(/SIMULATED/).waitFor({ timeout: 8000 }).catch(async error => {
      throw new Error(`${error.message}\n${JSON.stringify({ errors, source: await mix.locator("#mix-source").textContent(),
        status: await page.locator("#layout-status").textContent() })}`);
    });
    assert.equal(await mix.locator(".mix-fallback").count(), 0, "synthetic browser has 3D rendering");
    await mix.waitForFunction(() => document.querySelectorAll("#mix-input option").length === 16);
    if (process.env.MIX_LAYOUT_ONLY) {
      await mix.locator("#mix-reduced").check();
      if (process.env.MIX_LAYOUT_ONLY === "soundstage-capture") {
        await mix.getByRole("button", { name: "Soundstage", exact: true }).click();
        await mix.waitForFunction(() => document.querySelector("#mix-source").textContent.includes("SIMULATED") &&
          window.WingOriginalVisuals.diagnostic("stageCount") > 0, null, { timeout: 60000 });
        await mix.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await mix.screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, "mix-sizing-soundstage-populated.png"), timeout: 120000 });
        console.log("Soundstage data after capture:", await mix.evaluate(() => ({
          source: document.querySelector("#mix-source").textContent,
          stageCount: window.WingOriginalVisuals.diagnostic("stageCount")
        })));
        return;
      }
      await mix.getByRole("button", { name: "Spectrum", exact: true }).click();
      await mix.locator('[data-testid="spectrum-details-toggle"]').waitFor({ timeout: 60000 });
      if (process.env.MIX_LAYOUT_ONLY === "restored") {
        const bounds = await mix.locator("#mix-stage").boundingBox();
        assert.ok(bounds.y + bounds.height < 720, "artwork fits the standard 700 by 720 window");
        assert.ok(bounds.height > 350, "artwork uses the remaining standard-window height");
        await mix.locator('[data-testid="spectrum-details-toggle"]').scrollIntoViewIfNeeded();
        assert.ok(await mix.locator('[data-testid="spectrum-details-toggle"]').isVisible(), "legend can be reached");
        await mix.getByRole("button", { name: "Universe", exact: true }).click();
        const universe = await mix.locator("#mix-stage").boundingBox();
        assert.ok(universe.y + universe.height < 720, "Universe fits the standard window");
        await mix.getByRole("button", { name: "Soundstage", exact: true }).click();
        const soundstage = await mix.locator("#mix-stage").boundingBox();
        assert.ok(soundstage.y + soundstage.height < 720, "Soundstage fits the standard window");
        return;
      }
      if (process.env.MIX_LAYOUT_ONLY === "small") {
        await mix.locator('[data-testid="spectrum-details-toggle"]').scrollIntoViewIfNeeded();
        assert.ok(await mix.locator('[data-testid="spectrum-details-toggle"]').isVisible(), "legend remains reachable in a small window");
        assert.ok(await mix.evaluate(() => document.body.scrollHeight > document.body.clientHeight &&
          getComputedStyle(document.body).overflowY === "auto"), "small windows scroll instead of clipping controls");
        await mix.locator('[data-testid="spectrum-details-toggle"]').click();
        await mix.locator("#mix-fit").scrollIntoViewIfNeeded();
        assert.ok(await mix.locator("#mix-fit").isVisible(), "top controls remain reachable");
        return;
      }
      if (await mix.locator('[data-testid="spectrum-details"]').getAttribute("open") !== null)
        await mix.locator('[data-testid="spectrum-details-toggle"]').click();
      await mix.waitForTimeout(2000);
      const metrics = await mix.evaluate(() => {
        const box = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }; };
        const canvas = document.querySelector('[data-testid="spectrum-canvas"]');
        return { viewport: { width: innerWidth, height: innerHeight }, shell: box(document.querySelector(".mix-shell")),
          stage: box(document.querySelector("#mix-stage")), canvas: box(canvas), wrapper: box(canvas.parentElement),
          backing: { width: canvas.width, height: canvas.height }, dpr: devicePixelRatio };
      });
      console.log("Spectrum layout:", JSON.stringify(metrics));
      if (process.env.MIX_SCREENSHOT_DIR)
        await mix.screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, `mix-sizing-${process.env.MIX_LAYOUT_ONLY}.png`), timeout: 120000 });
      if (!process.env.MIX_EXPECT_FIT) return;
      assert.ok(metrics.shell.bottom > metrics.viewport.height - 20, "panel fills window height");
      assert.ok(metrics.stage.bottom > metrics.viewport.height - 80, "stage fills remaining height");
      assert.ok(Math.abs(metrics.canvas.height - metrics.wrapper.height) < 2, "visible canvas fills drawing wrapper");
      assert.ok(metrics.canvas.height > 850, "spectrum canvas uses available height");
      const sourceSelect = mix.locator('[data-testid="spectrum-source"]');
      await sourceSelect.locator('option[value="2"]').waitFor({ state: "attached", timeout: 60000 });
      const [channelDetails] = await Promise.all([context.waitForEvent("page"), sourceSelect.selectOption("2")]);
      await channelDetails.locator("#mix-title").getByText(/02.*Snare/).waitFor({ timeout: 15000 });
      await channelDetails.close();
      await sourceSelect.selectOption("all");
      assert.equal(context.pages().length, 2, "choosing the demo mix does not open channel details");
      const canvas = mix.locator('[data-testid="spectrum-canvas"]');
      const initialPose = await mix.evaluate(() => window.WingOriginalVisuals.diagnostic("spectrum")?.camera);
      assert.ok(initialPose, "3D spectrum camera is available");
      await canvas.focus();
      await mix.keyboard.press("ArrowRight");
      await mix.keyboard.press("+");
      await mix.waitForTimeout(1000);
      const beforePose = await mix.evaluate(() => window.WingOriginalVisuals.diagnostic("spectrum")?.camera);
      assert.notDeepEqual(beforePose, initialPose, "camera responds to rotation and zoom");
      await mix.setViewportSize({ width: 1280, height: 800 });
      await mix.waitForTimeout(2000);
      const small = await mix.locator('[data-testid="spectrum-canvas"]').boundingBox();
      assert.ok(small.height > 350 && small.height < metrics.canvas.height, "spectrum adjusts on restore");
      await mix.setViewportSize({ width: 2254, height: 1453 });
      await mix.waitForTimeout(2000);
      const afterPose = await mix.evaluate(() => window.WingOriginalVisuals.diagnostic("spectrum")?.camera);
      assert.deepEqual(afterPose, beforePose, "resizing preserves spectrum camera");
      await mix.evaluate(() => window.WingOriginalVisuals.update({
        sourceKey: "unavailable", inputs: [], mode: "spectrum", pairs: [], reducedMotion: true
      }));
      await mix.waitForFunction(() => window.WingOriginalVisuals.diagnostic("spectrum")?.sources.length > 1, null, { timeout: 60000 });
      assert.deepEqual(await mix.evaluate(() => window.WingOriginalVisuals.diagnostic("spectrum")?.camera),
        beforePose, "temporary unavailable data does not reset the view");
      await mix.locator('[data-testid="spectrum-details-toggle"]').click();
      const expanded = await mix.locator('[data-testid="spectrum-canvas"]').boundingBox();
      await mix.locator('[data-testid="spectrum-details-toggle"]').click();
      const collapsed = await mix.locator('[data-testid="spectrum-canvas"]').boundingBox();
      assert.ok(collapsed.height > expanded.height, "chart grows when legend is collapsed");
      await mix.getByRole("button", { name: "Flat", exact: true }).click();
      const flat = await mix.locator('[data-testid="spectrum-canvas"]').boundingBox();
      assert.ok(flat.height > 850, "flat spectrum fills available height");
      await mix.getByRole("button", { name: "3D", exact: true }).click();
      await mix.waitForFunction(() => window.WingOriginalVisuals.diagnostic("spectrum")?.camera !== null);
      assert.deepEqual(await mix.evaluate(() => window.WingOriginalVisuals.diagnostic("spectrum")?.camera),
        beforePose, "switching between flat and 3D preserves the view");
      const poses = {};
      const samePosition = (actual, expected) => actual.every((value, i) => Math.abs(value - expected[i]) < 0.001);
      for (const [mode, name] of [["universe", "Universe"], ["soundstage", "Soundstage"], ["spectrum", "Spectrum"]]) {
        await mix.getByRole("button", { name, exact: true }).click();
        await mix.waitForTimeout(2500);
        if (mode === "soundstage") {
          await mix.waitForFunction(() => window.WingOriginalVisuals.diagnostic("stageCount") > 0, null, { timeout: 60000 });
          await mix.waitForTimeout(1500);
        }
        const stage = await mix.locator("#mix-stage").boundingBox();
        assert.ok(stage.height > 1100, `${name} stage fills the large window`);
        if (mode !== "spectrum") {
          const sceneCanvas = mix.locator("#mix-stage canvas").first();
          const bounds = await sceneCanvas.boundingBox();
          assert.ok(Math.abs(bounds.height - stage.height) < 3 && Math.abs(bounds.width - stage.width) < 3,
            `${name} drawing fills its stage`);
          await mix.waitForFunction(() => window.WingOriginalVisuals.diagnostic("camera")?.animating === false);
          await sceneCanvas.focus();
          await mix.keyboard.press("ArrowRight");
          await mix.keyboard.press("+");
          await mix.waitForTimeout(500);
          poses[mode] = await mix.evaluate(() => window.WingOriginalVisuals.diagnostic("camera"));
        }
        if (process.env.MIX_SCREENSHOT_DIR)
          await mix.screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, `mix-sizing-${mode}.png`), timeout: 120000 });
        await mix.setViewportSize({ width: 1280, height: 800 });
        await mix.waitForTimeout(1000);
        const restoredStage = await mix.locator("#mix-stage").boundingBox();
        assert.ok(restoredStage.height > 550 && restoredStage.height < stage.height, `${name} resizes with the window`);
        if (mode !== "spectrum") {
          const resizedPose = await mix.evaluate(() => window.WingOriginalVisuals.diagnostic("camera"));
          assert.ok(samePosition(resizedPose.position, poses[mode].position), `${name} preserves rotation and zoom on resize`);
        }
        await mix.setViewportSize({ width: 2254, height: 1453 });
      }
      await mix.getByRole("button", { name: "Universe", exact: true }).click();
      await mix.waitForTimeout(1000);
      assert.ok(samePosition((await mix.evaluate(() => window.WingOriginalVisuals.diagnostic("camera"))).position,
        poses.universe.position), "returning to Universe restores its camera");
      assert.deepEqual(errors, []);
      return;
    }
    await mix.waitForFunction(() => (window.WingOriginalVisuals?.diagnostic("perf")?.samples ?? 0) >= 10, null, { timeout: 30000 });
    await mix.locator("#mix-source").getByText(/SIMULATED/).waitFor({ timeout: 10000 });
    const perf = await mix.evaluate(() => window.WingOriginalVisuals?.diagnostic("perf"));
    console.log("Synthetic default-window WebGL performance:", JSON.stringify(perf));
    assert.equal(context.pages().length, 2, "opening or refreshing 3D Mix does not open details");
    assert.equal(await mix.locator(".mix-info").count(), 0, "details do not occupy the 3D window");
    assert.ok((await mix.locator("#mix-stage").boundingBox()).width > 1100, "3D view uses the freed width");
    if (process.env.MIX_SCREENSHOT_DIR) await mix.screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, "mix-details-after.png") });
    const first = await mix.waitForFunction(() => {
      const point = window.WingOriginalVisuals?.diagnostic("slots")?.["1"];
      return point?.visible ? point : false;
    }, null, { timeout: 10000 });
    const initialPoint = await first.jsonValue();
    await first.dispose();
    let [details] = await Promise.all([context.waitForEvent("page"), mix.mouse.click(initialPoint.x, initialPoint.y)]);
    await details.locator("#mix-title").getByText(/01.*Kick/).waitFor();
    if (process.env.MIX_SCREENSHOT_DIR) await details.screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, "mix-details-window.png") });
    await details.close();
    await mix.getByRole("button", { name: "Soundstage", exact: true }).click();
    await mix.getByRole("button", { name: "Universe", exact: true }).click();
    await mix.waitForTimeout(1000);
    assert.equal(context.pages().length, 2, "switching views or refreshing does not reopen details");
    await mix.waitForFunction(() => document.querySelectorAll("#mix-input option").length === 16, null, { timeout: 15000 });
    await mix.evaluate(() => { window.savedDetailsOpen = window.open; window.open = () => null; });
    await mix.locator("#mix-input").selectOption("2");
    await mix.locator("#channel-inspector-status").getByText(/Pop-up blocked/).waitFor();
    await mix.evaluate(() => { window.open = window.savedDetailsOpen; });
    const pointHandle = await mix.waitForFunction(() => {
      const point = window.WingOriginalVisuals?.diagnostic("slots")?.["2"];
      return point?.visible ? point : false;
    }, null, { timeout: 10000 }).catch(async error => {
      throw new Error(`${error.message}\n${JSON.stringify({ errors, status: await mix.locator("#channel-inspector-status").textContent(),
        canvases: await mix.locator("canvas").count(), body: (await mix.locator("body").innerText()).slice(0, 1000),
        slots: await mix.evaluate(() => window.WingOriginalVisuals?.diagnostic("slots")),
        origin, head: await mix.evaluate(() => document.head.innerHTML.slice(-1500)),
        timing: await mix.evaluate(() => ({ ready: document.readyState, resources: performance.getEntriesByType("resource").map(x => x.name), href: location.href })),
        requests: requests.filter(r => !r.url.startsWith("/api/")) })}`);
    });
    const point = await pointHandle.jsonValue();
    await pointHandle.dispose();
    [details] = await Promise.all([context.waitForEvent("page"), mix.mouse.click(point.x, point.y)]);
    await details.locator("#mix-title").getByText(/02.*Snare/).waitFor().catch(async error => {
      throw new Error(`${error.message}; ${JSON.stringify({ title: await details.locator("#mix-title").textContent(),
        selection: await mix.locator("#mix-input").inputValue(), source: await mix.locator("#mix-source").textContent(),
        clicked: point, slots: await mix.evaluate(() => window.WingOriginalVisuals?.diagnostic("slots")) })}`);
    });
    await mix.locator("#mix-next").click();
    assert.match(await details.locator("#mix-title").textContent(), /03.*Hi-Hat/);
    await mix.locator("#mix-prev").click();
    assert.match(await details.locator("#mix-title").textContent(), /02.*Snare/);
    assert.equal(context.pages().length, 3, "new selections reuse one details window");
    const [routing] = await Promise.all([context.waitForEvent("page"), details.locator("#mix-routing").click()]);
    assert.match(await routing.locator("h1").textContent(), /Routing.*input 2/);
    await routing.close();
    assert.equal(await page.locator("#selected-title").textContent(), selectedBefore);
    const stage = mix.locator("#mix-stage"), before = await stage.screenshot();
    await stage.locator("canvas").first().focus(); await mix.keyboard.press("ArrowRight"); await mix.waitForTimeout(250);
    assert.notDeepEqual(await stage.screenshot(), before, "keyboard rotation changes the rendered scene");
    await mix.keyboard.press("Home");
    await mix.locator("#mix-reduced").check();
    await details.close();
    for (const name of ["Properties", "Routing", "Effects", "Sends on Fader"]) {
      await mix.locator("#mix-stage").click({ button: "right", position: { x: 10, y: 10 } });
      assert.equal(context.pages().length, 2, "a context menu does not open details");
      const [inspector] = await Promise.all([context.waitForEvent("page", { timeout: 20000 }), mix.getByRole("menuitem", { name, exact: true }).click()])
        .catch(async error => { throw new Error(`${name}: ${error.message}; ${JSON.stringify({ status: await mix.locator("#channel-inspector-status").textContent(), errors, pages: context.pages().map(p => p.url()) })}`); });
      assert.match(await inspector.locator("h1").textContent(), /input 2/);
      assert.match(await inspector.locator("[role=status]").textContent(), /SIMULATED/);
      await inspector.close();
    }
    [details] = await Promise.all([context.waitForEvent("page"), mix.locator("#mix-input").selectOption("3")]);
    await details.locator("#mix-title").getByText(/03.*Hi-Hat/).waitFor();
    for (const [view, name] of [["soundstage", "Soundstage"], ["spectrum", "Spectrum"]]) {
      await mix.getByRole("button", { name, exact: true }).click();
      await mix.waitForTimeout(4500);
      assert.match(await details.locator("#mix-spectrum-status").textContent(), /SIMULATED/);
      if (view === "soundstage") {
        await details.close();
        if (process.env.MIX_SCREENSHOT_DIR) await mix.screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, "mix-soundstage-click.png") });
        const cloud = await mix.waitForFunction(() => {
          const point = window.WingOriginalVisuals?.diagnostic("slots")?.["9"];
          return point?.visible ? point : false;
        }, null, { timeout: 10000 });
        const cloudPoint = await cloud.jsonValue(); await cloud.dispose();
        let hit = null;
        for (const dy of [0, -15, 15, -30, 30, -45, 45, -60, 60]) {
          for (const dx of [0, -15, 15, -30, 30]) {
            await mix.mouse.move(cloudPoint.x + dx, cloudPoint.y + dy);
            if (await mix.evaluate(() => document.body.style.cursor === "pointer")) { hit = { x: cloudPoint.x + dx, y: cloudPoint.y + dy }; break; }
          }
          if (hit) break;
        }
        assert.ok(hit, "a visible Soundstage cloud can be pointed to");
        [details] = await Promise.all([context.waitForEvent("page", { timeout: 20000 }), mix.mouse.click(hit.x, hit.y)]);
        assert.match(await details.locator("#mix-title").textContent(), /^\d\d · /);
      }
      if (view === "spectrum") {
        await mix.locator('[data-testid="spectrum-source"]').selectOption("3");
        assert.match(await details.locator("#mix-title").textContent(), /03.*Hi-Hat/);
        await details.close();
        await mix.locator('[data-testid="spectrum-source"]').selectOption("all");
        await mix.locator('[data-testid="spectrum-style"]').selectOption("mountain");
        assert.equal(context.pages().length, 2, "mix and style choices do not open channel details");
        [details] = await Promise.all([context.waitForEvent("page"), mix.locator('[data-testid="spectrum-source"]').selectOption("2")]);
        await details.locator("#mix-title").getByText(/02.*Snare/).waitFor();
      }
    }
    mode = "live";
    await mix.locator("#mix-source").getByText(/LIVE ASIO/).waitFor({ timeout: 10000 });
    assert.equal(await mix.locator("#mix-input option").count(), 48);
    assert.match(await details.locator("#mix-pairs").textContent(), /ASIO inputs 33\/34.*ASIO inputs 37\/38/);
    await mix.getByRole("button", { name: "Universe", exact: true }).click();
    await mix.locator("#mix-input").selectOption("48");
    assert.match(await details.locator("#mix-title").textContent(), /48.*Input 48/);
    if (process.env.MIX_SCREENSHOT_DIR) {
      await mix.evaluate(() => {
        const label = document.createElement("div");
        label.id = "synthetic-test-label"; label.textContent = "SYNTHETIC TEST DATA";
        Object.assign(label.style, { position: "fixed", top: "0", right: "0", zIndex: "9999", background: "#ffd85c", color: "#111", padding: "4px" });
        document.body.append(label);
      });
      await mix.screenshot({ path: path.join(process.env.MIX_SCREENSHOT_DIR, "mix-48-inputs-preview.png") });
      await mix.locator("#synthetic-test-label").evaluate(element => element.remove());
    }
    await mix.locator("#mix-input").selectOption("33");
    assert.match(await details.locator("#mix-measurement").textContent(), /FOH Left/);
    await mix.locator("#mix-input").selectOption("37");
    assert.match(await details.locator("#mix-measurement").textContent(), /Stream Left/);
    await mix.getByRole("button", { name: "Spectrum", exact: true }).click();
    await details.locator("#mix-spectrum-status").getByText(/Recent measured spectrum/).waitFor({ timeout: 10000 });
    const observedRequests = requests.filter(entry => entry.url === "/api/audio/spectrum/37").length;
    await mix.waitForTimeout(2100);
    const furtherRequests = requests.filter(entry => entry.url === "/api/audio/spectrum/37").length - observedRequests;
    assert.ok(furtherRequests <= 3, "selected spectrum polling is bounded");
    const pending = new Promise(resolve => { spectrumStarted = resolve; });
    holdSpectrum = true;
    await Promise.race([pending, new Promise((_, reject) => setTimeout(() => reject(new Error("Spectrum request did not start")), 7000))]);
    mode = "stale"; epoch++;
    await mix.locator("#mix-source").getByText(/unavailable or stale/).waitFor({ timeout: 10000 });
    assert.equal(await mix.locator("#mix-input option").count(), 0);
    assert.doesNotMatch(await details.locator("#mix-pairs").textContent(), /33\/34|37\/38/);
    releaseSpectrum();
    await mix.waitForTimeout(500);
    assert.doesNotMatch(await details.locator("#mix-spectrum-status").textContent(), /Recent measured spectrum/);
    await mix.close();
    assert.match(await details.locator("#mix-measurement").textContent(), /unavailable/);
    assert.equal(await details.locator("#mix-routing").isDisabled(), true);
    await details.close();
    assert.deepEqual(errors, []);
    assert.ok(requests.every(entry => entry.method === "GET"));
    await context.close();
    mode = "demo";
    const fallbackContext = await browser.newContext();
    fallbackContext.on("page", child => child.on("pageerror", error => errors.push(error.message)));
    await fallbackContext.addInitScript(() => {
      const open = window.open;
      window.open = function (...args) {
        const popup = open.apply(this, args);
        const prototype = popup.HTMLCanvasElement.prototype, getContext = prototype.getContext;
        prototype.getContext = function (kind, ...rest) {
          return ["webgl", "webgl2", "experimental-webgl"].includes(kind) ? null : getContext.call(this, kind, ...rest);
        };
        return popup;
      };
    });
    await fallbackContext.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const fallbackPage = await fallbackContext.newPage();
    await fallbackPage.goto(origin);
    await fallbackPage.waitForFunction(() => demoCurrent());
    const [fallback] = await Promise.all([fallbackPage.waitForEvent("popup"), fallbackPage.locator("#open-3d-mix").click()]);
    await fallback.locator("#channel-inspector-status").getByText(/3D graphics are unavailable/).waitFor();
    const [fallbackDetails] = await Promise.all([fallbackContext.waitForEvent("page"), fallback.locator("#mix-input").selectOption("2")]);
    await fallbackDetails.locator("#mix-title").getByText(/02.*Snare/).waitFor();
    for (const view of ["Soundstage", "Spectrum", "Universe"]) {
      await fallback.getByRole("button", { name: view, exact: true }).click();
      await fallback.locator("#mix-next").click();
      assert.equal(await fallback.getByRole("button", { name: view, exact: true }).getAttribute("aria-pressed"), "true");
      if (view !== "Universe") await fallbackDetails.locator("#mix-spectrum-status").getByText(/SIMULATED/).waitFor();
    }
    mode = "live";
    await fallback.locator("#mix-source").getByText(/LIVE ASIO/).waitFor();
    await fallback.getByRole("button", { name: "Soundstage", exact: true }).click();
    await fallback.locator("#mix-input").selectOption("33");
    await fallbackDetails.locator("#mix-spectrum-status").getByText(/Recent measured spectrum/).waitFor();
    assert.match(await fallbackDetails.locator("#mix-measurement").textContent(), /FOH Left/);
    mode = "stale"; epoch++;
    await fallback.locator("#mix-source").getByText(/unavailable or stale/).waitFor();
    for (const view of ["Soundstage", "Spectrum", "Universe"]) {
      await fallback.getByRole("button", { name: view, exact: true }).click();
      assert.match(await fallbackDetails.locator("#mix-measurement").textContent(), /unavailable/);
      assert.equal(await fallback.locator("#mix-input option").count(), 0);
      assert.doesNotMatch(await fallbackDetails.locator("#mix-pairs").textContent(), /33\/34|37\/38/);
    }
    mode = "live";
    await fallback.locator("#mix-source").getByText(/LIVE ASIO/).waitFor();
    await fallback.locator("#mix-input").selectOption("48");
    assert.match(await fallbackDetails.locator("#mix-title").textContent(), /48.*Input 48/);
    assert.deepEqual(errors, []);
    assert.ok(requests.every(entry => entry.method === "GET"));
    await fallbackContext.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
