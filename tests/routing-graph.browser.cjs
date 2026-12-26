const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const test = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

test("routing graphs support demo interaction and offline snapshot context", async () => {
  const html = fs.readFileSync(process.env.ROUTING_HTML || "index.html", "utf8"), requests = [];
  let snapshot = null, replacement = false, holdNextRead = false, releaseRead, readStarted;
  const example = {
    format: "synthetic", creatorFirmware: "synthetic", usbMode: "UNKNOWN", assignedUsbOutputs: 0,
    unknownUsbOutputs: 0, usbOutputs: [], mainOutputs: [], channels: [
      { channel: 1, fields: { name: "Synthetic Kick" } }, { channel: 2, fields: { name: "Synthetic Snare" } }
    ],
    rawDocument: { ae_data: {
      ch: {
        1: { name: "Synthetic Kick", mute: false, fdr: -4.5, flt: { lc: true, lcf: 300 },
          in: { conn: { grp: "LCL", in: 1, altgrp: "AES", altin: 5 }, set: { srcauto: false, altsrc: false } },
          main: { 1: { on: true, lvl: -3, pre: false }, 3: { on: false, lvl: -12, pre: true } },
          send: { 1: { on: true, lvl: -9, mode: "PRE" }, 2: { lvl: -20 } } },
        2: { name: "Synthetic Snare", mute: false, in: { conn: { grp: "LCL", in: 2 }, set: { srcauto: false, altsrc: false } },
          main: { 1: { on: true }, 2: { on: true, pre: false } }, send: {}, flt: { lc: false } },
        3: { name: "Synthetic Shared Source", in: { conn: { grp: "LCL", in: 1 } }, main: {}, send: {} }
      },
      bus: { 1: { name: "Synthetic Monitor", send: { MX1: { on: true, lvl: -8, mode: "POST" } } } },
      main: { 1: { name: "Synthetic House" }, 3: {} }, mtx: { 1: { name: "Synthetic Matrix" } },
      io: { in: { LCL: { 1: { mute: false }, 2: { mute: true } } }, out: { USB: { 1: { grp: "BUS", in: 1 } } } }
    } }
  };
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/api/snapshot" && ["POST", "DELETE"].includes(request.method)) {
      request.resume();
      snapshot = request.method === "POST" ? (replacement ? { ...example, rawDocument: { ae_data: {
        ...example.rawDocument.ae_data, ch: { ...example.rawDocument.ae_data.ch,
          1: { ...example.rawDocument.ae_data.ch[1], name: "Synthetic Replacement" } }
      } } } : example) : null;
      return response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    }
    if (request.method !== "GET") return response.writeHead(405).end();
    if (request.url === "/api/snapshot" && holdNextRead) {
      holdNextRead = false;
      const stale = snapshot;
      releaseRead = () => response.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ snapshot: stale, comparisons: [] }));
      readStarted();
      return;
    }
    if (request.url === "/") {
      response.setHeader("Content-Type", "text/html; charset=utf-8"); return response.end(html);
    }
    const fixtures = {
      "/api/healthz": { status: "ready", copilotChat: "enabled" },
      "/api/audio/devices": { supported: true, devices: [] },
      "/api/audio/state": { active: false, measurements: [], lastError: null },
      "/api/audio/mappings": { deviceName: "", mappings: [] },
      "/api/console/monitor": { active: false, channels: [], lastError: null },
      "/api/console/history": { observations: [], processing: [], changes: [] },
      "/api/advice/history": { status: {}, reviewVersion: 2, entries: [] },
      "/api/audio/history?limit=360": { status: {}, entries: [] },
      "/api/snapshot": { snapshot, comparisons: [] },
      "/api/advisor/settings": { peakThresholds: { warningDbfs: -6, criticalDbfs: -3 } },
      "/api/change-comparisons": [], "/api/demo/advice": { advice: [] }
    };
    response.writeHead(request.url in fixtures ? 200 : 404, { "Content-Type": "application/json" });
    response.end(JSON.stringify(fixtures[request.url] || {}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true,
      executablePath: process.env.BROWSER_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      ignoreDefaultArgs: ["--disable-popup-blocking"] });
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const errors = [];
    context.on("page", child => child.on("pageerror", error => errors.push(error.message)));
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => demoCurrent());
    const [overview] = await Promise.all([page.waitForEvent("popup"), page.locator('[data-pop-panel="channels-panel"]').click()]);
    await overview.locator(".channel-select").nth(0).click({ button: "right" });
    const [routing] = await Promise.all([context.waitForEvent("page"), overview.getByRole("menuitem", { name: "Routing" }).click()]);
    await routing.setViewportSize({ width: 850, height: 850 });
    await routing.getByRole("list", { name: "Route details" }).getByText(/Bus 2: off/).waitFor();
    await routing.getByRole("button", { name: "Fit graph" }).click();
    const graphState = () => page.evaluate(() => {
      const state = [...inspectorWindows.values()].find(item => item.kind === "routing");
      const graph = state.routing.graph;
      const nodes = graph?.nodes().toArray() || [];
      let overlaps = 0;
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        if (Math.abs(a.position("x") - b.position("x")) < (a.outerWidth() + b.outerWidth()) / 2 &&
            Math.abs(a.position("y") - b.position("y")) < (a.outerHeight() + b.outerHeight()) / 2) overlaps++;
      }
      return { failed: state.routing.failed, count: graph?.nodes().length, zoom: graph?.zoom(), pan: graph?.pan(),
        channel: graph?.getElementById("channel").position(), rendered: graph?.getElementById("channel").renderedPosition(), overlaps };
    });
    let before = await graphState();
    assert.equal(before.failed, false);
    assert.equal(before.count, 6);
    assert.equal(before.overlaps, 0);
    async function clickNode(window, selector, id, inspector = false) {
      const position = await page.evaluate(({ id, inspector }) => {
        const view = inspector ? [...inspectorWindows.values()].find(item => item.kind === "routing").routing : snapshotRouting.routing;
        const node = view.graph.getElementById(id);
        if (!node.length) throw new Error(`Missing graph node ${id}`);
        return node.renderedPosition();
      }, { id, inspector });
      const rect = await window.locator(selector).boundingBox();
      await window.mouse.click(rect.x + position.x, rect.y + position.y);
    }
    async function hoverGraph(window, selector, id, inspector = false) {
      const position = await page.evaluate(({ id, inspector }) => {
        const view = inspector ? [...inspectorWindows.values()].find(item => item.kind === "routing").routing : snapshotRouting.routing;
        const element = view.graph.getElementById(id);
        if (!element.length) throw new Error(`Missing graph element ${id}`);
        return element.isNode() ? element.renderedPosition() : element.renderedMidpoint();
      }, { id, inspector });
      const rect = await window.locator(selector).boundingBox();
      await window.mouse.move(rect.x + position.x, rect.y + position.y);
      const tip = window.locator(`${selector} .routing-tooltip`);
      await tip.waitFor({ state: "visible" });
      const bounds = await tip.boundingBox();
      assert.ok(bounds.x >= rect.x && bounds.y >= rect.y &&
        bounds.x + bounds.width <= rect.x + rect.width && bounds.y + bounds.height <= rect.y + rect.height,
      "tooltip stays inside the graph");
      return tip;
    }
    assert.match(await routing.locator(".routing-legend").textContent(), /Channel.*Focus.*On.*Off.*Unknown.*Alternate/s);
    let tip = await hoverGraph(routing, ".routing-graph", "channel", true);
    assert.match(await tip.textContent(), /Input 01.*Simulated settings.*Fader: −5\.0 dB.*Mute: off.*LCL 1/s);
    tip = await hoverGraph(routing, ".routing-graph", "destination:Bus 1", true);
    assert.match(await tip.textContent(), /Bus 1.*Connected route: Input 01.*Bus 1: on.*-10\.0 dB.*PRE.*simulated.*not destination fader/s);
    tip = await hoverGraph(routing, ".routing-graph", "send:Bus 1", true);
    assert.match(await tip.textContent(), /Input 01.*Bus 1: on.*-10\.0 dB.*PRE.*simulated/s);
    await page.evaluate(() => {
      window.originalDemoSettings = demoChannelSettings;
      demoChannelSettings = input => ({ ...originalDemoSettings(input), sends: originalDemoSettings(input).sends.map(send =>
        send.destination === "Bus 1" ? { ...send, levelDb: -21 } : send) });
      updateInspectorWindows();
    });
    assert.match(await tip.textContent(), /-21\.0 dB/, "hover details refresh with the existing graph data");
    await page.evaluate(() => { demoChannelSettings = originalDemoSettings; updateInspectorWindows(); });
    await clickNode(routing, ".routing-graph", "destination:Main 1", true);
    assert.equal(await routing.locator(".routing-tooltip").isVisible(), false, "refocusing clears the tooltip");
    await routing.getByRole("heading", { name: "Routing · Main 1" }).waitFor();
    assert.deepEqual(await page.evaluate(() => [...inspectorWindows.values()].find(item => item.kind === "routing")
      .routing.graph.nodes(".routing-focus").map(node => node.id())), ["destination:Main 1"]);
    assert.match(await routing.locator("[role=status]").textContent(), /partial available routing/);
    assert.match(await routing.getByRole("list", { name: "Route details" }).textContent(), /SIMULATED routes only/);
    assert.match(await routing.getByRole("list", { name: "Route details" }).textContent(), /Input 02.*Main 1/);
    await clickNode(routing, ".routing-graph", "channel:2", true);
    await routing.getByRole("heading", { name: /Routing · Input 02/ }).waitFor();
    assert.deepEqual(await page.evaluate(() => [...inspectorWindows.values()].find(item => item.kind === "routing")
      .routing.graph.nodes(".routing-focus").map(node => node.id())), ["channel:2"]);
    assert.match(await routing.getByRole("list", { name: "Route details" }).textContent(), /Input 02.*Bus 1/);
    await routing.getByRole("button", { name: "Return to initial channel" }).click();
    assert.match(await routing.locator("h1").textContent(), /input 1/);
    before = await graphState();
    if (process.env.ROUTING_SCREENSHOT) await routing.screenshot({ path: process.env.ROUTING_SCREENSHOT, fullPage: true });
    const stage = routing.locator(".routing-graph"), box = await stage.boundingBox();
    await routing.mouse.move(box.x + before.rendered.x, box.y + before.rendered.y);
    await routing.mouse.down();
    await routing.mouse.move(box.x + before.rendered.x + 45, box.y + before.rendered.y + 35, { steps: 8 });
    await routing.mouse.up();
    const dragged = await graphState();
    assert.match(await routing.locator("h1").textContent(), /input 1/, "drag does not change focus");
    assert.ok(Math.hypot(dragged.channel.x - before.channel.x, dragged.channel.y - before.channel.y) > 10, "drag moves the graph node");
    await page.waitForTimeout(1400);
    assert.deepEqual((await graphState()).channel, dragged.channel, "polling retains the dragged position");
    await routing.getByRole("button", { name: "Zoom in" }).click();
    assert.ok((await graphState()).zoom > dragged.zoom);
    await routing.getByRole("button", { name: "Fit graph" }).click();
    const panBefore = (await graphState()).pan;
    await routing.mouse.move(box.x + box.width - 30, box.y + box.height - 30);
    await routing.mouse.down();
    await routing.mouse.move(box.x + box.width - 70, box.y + box.height - 60, { steps: 8 });
    await routing.mouse.up();
    const panAfter = (await graphState()).pan;
    assert.ok(Math.hypot(panAfter.x - panBefore.x, panAfter.y - panBefore.y) > 10, "dragging the background pans the graph");
    await routing.setViewportSize({ width: 720, height: 760 });
    assert.ok(await stage.isVisible());
    await page.evaluate(() => {
      const original = demoChannelSettings;
      demoChannelSettings = input => ({ ...original(input), sends: [
        ...Array.from({ length: 4 }, (_, i) => ({ destination: `Main ${i + 1}`, enabled: i % 2 === 0, levelDb: -6, mode: "POST" })),
        ...Array.from({ length: 16 }, (_, i) => ({ destination: `Bus ${i + 1}`, enabled: i % 3 === 0 ? null : i % 2 === 0, levelDb: -9, mode: "PRE" }))
      ] });
      updateInspectorWindows();
    });
    const dense = await graphState();
    assert.equal(dense.count, 22);
    assert.equal(dense.overlaps, 0);
    assert.match(await routing.getByRole("list", { name: "Route details" }).textContent(), /Bus 16: unknown|Bus 16: off/);
    await overview.locator(".channel-select").nth(1).click({ button: "right" });
    const [other] = await Promise.all([context.waitForEvent("page"), overview.getByRole("menuitem", { name: "Routing" }).click()]);
    assert.match(await other.locator("h1").textContent(), /input 2/);
    assert.match(await routing.locator("h1").textContent(), /input 1/);
    await page.evaluate(() => { audioStateCheckedAt = 0; renderAdvice(); updateInspectorWindows(); });
    assert.match(await routing.locator("[role=status]").textContent(), /Source changed or is unavailable/);
    assert.equal(await routing.getByRole("list", { name: "Route details" }).textContent(), "");

    await page.evaluate(() => {
      const open = window.open;
      window.open = function (url, name, features) {
        window.lastPopupFeatures = features;
        return open.call(this, url, name, features);
      };
    });
    const [offline] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-snapshot").click()]);
    const dimensions = await page.evaluate(() => ({ features: window.lastPopupFeatures, width: screen.availWidth, height: screen.availHeight }));
    assert.match(dimensions.features, new RegExp(`width=${dimensions.width},height=${dimensions.height}`));
    await offline.setViewportSize({ width: 950, height: 1000 });
    assert.equal(await offline.locator("#snapshot-empty").isVisible(), true);
    await offline.locator("#snapshot-import").click();
    assert.match(await offline.locator("#snapshot-status").textContent(), /Select a .snap/);
    await offline.locator("#snapshot-file").setInputFiles({ name: "synthetic.snap", mimeType: "application/octet-stream", buffer: Buffer.from("synthetic") });
    await offline.locator("#snapshot-import").click();
    await offline.locator("#snapshot-empty").waitFor({ state: "hidden" });
    assert.equal(await offline.locator("#snapshot-summary").isVisible(), false);
    assert.equal(await offline.locator("#snapshot-raw").isVisible(), false);
    assert.match(await offline.locator("#snapshot-route-help").getAttribute("class"), /visually-hidden/);
    const graphBox = await offline.locator("#snapshot-route-graph").boundingBox();
    assert.ok(graphBox.width > 850 && graphBox.height > 600);
    const analysisBox = await offline.locator("#snapshot-analysis").boundingBox();
    assert.ok(graphBox.y + graphBox.height <= analysisBox.y && analysisBox.y + analysisBox.height < 1000,
      "analysis fits immediately below the graph");
    assert.match(await offline.locator("#snapshot-analysis-list").textContent(), /Muted source.*Synthetic Snare.*High low-cut frequency.*Synthetic Kick/s);
    await offline.setViewportSize({ width: 1300, height: 800 });
    const resized = await offline.locator("#snapshot-route-graph").boundingBox();
    assert.ok(resized.width > graphBox.width && resized.height < graphBox.height);
    if (process.env.SNAPSHOT_TOOLBAR_BEFORE) {
      await offline.getByText("Report output options", { exact: true }).click();
      await offline.waitForTimeout(100);
      await offline.getByRole("button", { name: "Fit graph" }).click();
      const box = await offline.locator("#snapshot-route-graph").boundingBox();
      console.log(`SNAPSHOT_TOOLBAR_BEFORE graph height: ${box.height}px`);
      await offline.screenshot({ path: process.env.SNAPSHOT_TOOLBAR_BEFORE });
      return;
    }
    const toolbar = offline.locator(".snapshot-toolbar");
    const rowMetrics = await toolbar.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const controls = [...element.children].filter(child => !child.hidden && !child.classList.contains("visually-hidden") && getComputedStyle(child).display !== "none");
      return { bounds: { left: bounds.left, right: bounds.right }, scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth, controls: controls.map(child => {
          const box = child.getBoundingClientRect();
          return { left: box.left, right: box.right, center: box.top + box.height / 2 };
        }) };
    });
    assert.ok(rowMetrics.controls.every(item => Math.abs(item.center - rowMetrics.controls[0].center) < 2), "controls occupy one row");
    assert.ok(rowMetrics.scrollWidth <= rowMetrics.clientWidth + 1, "desktop toolbar fits without clipping");
    const longLabelsFit = await offline.evaluate(() => {
      const title = document.getElementById("snapshot-route-title");
      const entry = document.getElementById("snapshot-entry");
      const oldTitle = title.textContent, oldOption = entry.selectedOptions[0].textContent;
      title.textContent += " · " + "Long synthetic routing name ".repeat(8);
      entry.selectedOptions[0].textContent += " " + "Long synthetic channel name ".repeat(8);
      const titleBox = title.getBoundingClientRect(), entryBox = entry.getBoundingClientRect();
      const toolbarBox = document.querySelector(".snapshot-toolbar").getBoundingClientRect();
      const result = title.scrollWidth > title.clientWidth && titleBox.right <= toolbarBox.right &&
        entryBox.right <= toolbarBox.right && Math.abs(titleBox.top + titleBox.height / 2 - entryBox.top - entryBox.height / 2) < 2;
      title.textContent = oldTitle; entry.selectedOptions[0].textContent = oldOption;
      return result;
    });
    assert.ok(longLabelsFit, "long channel and focus names do not add a row or clip other controls");
    await offline.getByRole("button", { name: "Fit graph" }).click();
    assert.equal(await offline.getByRole("button", { name: "Report output options" }).isVisible(), false);
    assert.equal(await offline.getByLabel("Saved FOH output").isVisible(), true);
    assert.equal(await offline.getByLabel("Saved livestream output").isVisible(), true);
    const openReportGraph = await offline.locator("#snapshot-route-graph").boundingBox();
    assert.ok(openReportGraph.height > 486.23, "expanded report options leave more graph height than the original viewer");
    if (process.env.SNAPSHOT_TOOLBAR_AFTER) {
      console.log(`SNAPSHOT_TOOLBAR_AFTER graph height: ${openReportGraph.height}px`);
      await offline.screenshot({ path: process.env.SNAPSHOT_TOOLBAR_AFTER });
    }
    await offline.getByLabel("Saved FOH output").selectOption("bus.1");
    await offline.getByLabel("Saved livestream output").selectOption("main.1");
    await offline.setViewportSize({ width: 760, height: 700 });
    await offline.evaluate(() => { document.body.style.zoom = "1.25"; });
    await offline.locator("#snapshot-route-fit").scrollIntoViewIfNeeded();
    await offline.getByRole("button", { name: "Fit graph" }).click();
    assert.ok(await toolbar.evaluate(element => element.scrollWidth > element.clientWidth), "narrow toolbar scrolls rather than adding a row");
    const narrowHeight = await offline.locator("#snapshot-route-graph").evaluate(element => element.clientHeight);
    assert.ok(narrowHeight > 250, "the narrow viewer retains usable graph space");
    await offline.getByRole("button", { name: "Report output options" }).click();
    const menuBox = await offline.locator(".snapshot-report-menu").boundingBox();
    assert.ok(menuBox.x >= 0 && menuBox.y >= 0 && menuBox.x + menuBox.width <= 760 && menuBox.y + menuBox.height <= 700,
      `report options remain within the scaled narrow window: ${JSON.stringify(menuBox)}`);
    assert.equal(await offline.getByLabel("Saved FOH output").inputValue(), "bus.1");
    assert.equal(await offline.getByLabel("Saved livestream output").inputValue(), "main.1");
    await offline.setViewportSize({ width: 650, height: 650 });
    await offline.waitForTimeout(100);
    const resizedMenuBox = await offline.locator(".snapshot-report-menu").boundingBox();
    assert.ok(resizedMenuBox.x >= 0 && resizedMenuBox.x + resizedMenuBox.width <= 650,
      `open report options stay inside a resized window: ${JSON.stringify(resizedMenuBox)}`);
    await offline.keyboard.press("Escape");
    assert.equal(await offline.getByRole("button", { name: "Report output options" }).getAttribute("aria-expanded"), "false");
    await offline.evaluate(() => { document.body.style.zoom = ""; });
    await offline.setViewportSize({ width: 1300, height: 800 });
    const list = offline.getByRole("list", { name: "Saved route details" });
    assert.match(await list.textContent(), /Primary input LCL 1.*Alternate input AES 5/s);
    assert.match(await list.textContent(), /Main 1.*on.*-3.0 dB.*POST/s);
    assert.match(await list.textContent(), /Main 3.*off.*PRE/s);
    assert.match(await list.textContent(), /Bus 2.*unknown/s);
    assert.doesNotMatch(await list.textContent(), /Matrix 1|Output USB/);
    await offline.getByRole("button", { name: "Fit graph" }).click();
    assert.deepEqual(await page.evaluate(() => snapshotRouting.routing.graph.nodes(".routing-focus").map(node => node.id())), ["CH.1"]);
    assert.match(await offline.locator(".routing-legend").textContent(), /Channel.*Focus.*On.*Off.*Unknown.*Alternate/s);
    tip = await hoverGraph(offline, "#snapshot-route-graph", "CH.1");
    assert.match(await tip.textContent(), /Input 01.*Synthetic Kick.*Saved snapshot.*Mute: off.*-4\.5.*units unverified.*Primary input: LCL 1/s);
    if (process.env.ROUTING_LEGEND_NODE) await offline.screenshot({ path: process.env.ROUTING_LEGEND_NODE });
    tip = await hoverGraph(offline, "#snapshot-route-graph", "CH.1:send:1");
    assert.match(await tip.textContent(), /Synthetic Kick.*Bus 1.*on.*-9\.0 dB.*PRE.*historical snapshot/s);
    if (process.env.ROUTING_LEGEND_EDGE) await offline.screenshot({ path: process.env.ROUTING_LEGEND_EDGE });
    tip = await hoverGraph(offline, "#snapshot-route-graph", "BUS.1");
    assert.match(await tip.textContent(), /Bus 1.*Synthetic Monitor.*Connected route:.*Synthetic Kick.*-9\.0 dB.*PRE.*not destination fader/s);
    tip = await hoverGraph(offline, "#snapshot-route-graph", "CH.1:main:3");
    assert.match(await tip.textContent(), /Main 3.*off.*-12\.0 dB.*PRE/s);
    tip = await hoverGraph(offline, "#snapshot-route-graph", "CH.1:send:2");
    assert.match(await tip.textContent(), /Bus 2.*unknown.*-20\.0 dB.*pre\/post unknown/s);
    tip = await hoverGraph(offline, "#snapshot-route-graph", "Alternate:SRC:AES.5");
    assert.match(await tip.textContent(), /Alternate input AES 5.*alternate assignment.*selected input unknown/s);
    await offline.getByRole("button", { name: "Zoom in" }).click();
    assert.equal(await tip.isVisible(), false, "zoom clears the tooltip");
    await offline.getByRole("button", { name: "Fit graph" }).click();
    if (process.env.ROUTING_PIVOT_BEFORE) await offline.screenshot({ path: process.env.ROUTING_PIVOT_BEFORE });
    await clickNode(offline, "#snapshot-route-graph", "BUS.1");
    await offline.locator("#snapshot-route-title").getByText(/Bus 1.*Synthetic Monitor/).waitFor();
    assert.match(await offline.locator("#snapshot-route-title").getAttribute("title"), /Bus 1.*Synthetic Monitor/);
    assert.equal(await offline.locator("#snapshot-entry").inputValue(), "1");
    assert.equal(await offline.getByLabel("Saved FOH output").inputValue(), "bus.1");
    assert.equal(await offline.getByLabel("Saved livestream output").inputValue(), "main.1");
    assert.match(await list.textContent(), /Synthetic Kick.*Bus 1.*Matrix 1/s);
    tip = await hoverGraph(offline, "#snapshot-route-graph", "BUS.1");
    assert.match(await tip.textContent(), /Routes shown: 1 incoming, 1 outgoing/);
    assert.deepEqual(await page.evaluate(() => snapshotRouting.routing.graph.nodes(".routing-focus").map(node => node.id())), ["BUS.1"]);
    await offline.getByRole("button", { name: "Fit graph" }).click();
    if (process.env.ROUTING_PIVOT_AFTER) await offline.screenshot({ path: process.env.ROUTING_PIVOT_AFTER });
    await page.evaluate(() => refreshSnapshot());
    await offline.getByRole("button", { name: "Zoom in" }).click();
    await offline.getByRole("button", { name: "Fit graph" }).click();
    await offline.setViewportSize({ width: 1200, height: 850 });
    assert.match(await offline.locator("#snapshot-route-title").textContent(), /Bus 1.*Synthetic Monitor/);
    await clickNode(offline, "#snapshot-route-graph", "MTX.1");
    await offline.locator("#snapshot-route-title").getByText(/Matrix 1.*Synthetic Matrix/).waitFor();
    assert.match(await list.textContent(), /Bus 1.*Matrix 1/);
    assert.deepEqual(await page.evaluate(() => snapshotRouting.routing.graph.nodes(".routing-focus").map(node => node.id())), ["MTX.1"]);
    await offline.getByRole("button", { name: "Return to saved channel" }).click();
    await clickNode(offline, "#snapshot-route-graph", "MAIN.1");
    await offline.locator("#snapshot-route-title").getByText(/Main 1.*Synthetic House/).waitFor();
    assert.match(await list.textContent(), /Synthetic Kick.*Main 1.*Synthetic Snare.*Main 1/s);
    await offline.getByRole("button", { name: "Return to saved channel" }).click();
    await clickNode(offline, "#snapshot-route-graph", "SRC:LCL.1");
    await offline.locator("#snapshot-route-title").getByText(/Input source LCL 1/).waitFor();
    assert.match(await list.textContent(), /Synthetic Kick.*Synthetic Shared Source/s);
    await offline.getByRole("button", { name: "Return to saved channel" }).click();
    await offline.getByRole("button", { name: "Show wider saved context" }).click();
    assert.match(await list.textContent(), /Bus 1.*Matrix 1.*on/s);
    assert.match(await list.textContent(), /Raw output source BUS 1 → output USB 1.*not linked to the strip/);
    assert.ok(await page.evaluate(() => snapshotRouting.routing.graph.nodes().length > 5));
    await clickNode(offline, "#snapshot-route-graph", "OUT:USB.1");
    await offline.locator("#snapshot-route-title").getByText(/Output USB 1/).waitFor();
    assert.match(await list.textContent(), /Raw output source BUS 1 → output USB 1.*not linked to the strip/);
    assert.doesNotMatch(await list.textContent(), /Synthetic Monitor/);
    await offline.getByRole("button", { name: "Return to saved channel" }).click();
    if (process.env.SNAPSHOT_ROUTING_SCREENSHOT) await offline.screenshot({ path: process.env.SNAPSHOT_ROUTING_SCREENSHOT });
    replacement = true;
    await clickNode(offline, "#snapshot-route-graph", "MAIN.1");
    await offline.locator("#snapshot-import").click();
    await offline.waitForFunction(() => document.getElementById("snapshot-route-list").textContent.includes("Synthetic Replacement"));
    assert.match(await offline.locator("#snapshot-route-title").getAttribute("title"), /Input 01.*Synthetic Replacement/);
    assert.equal(await offline.getByRole("button", { name: "Return to saved channel" }).isVisible(), false);
    assert.doesNotMatch(await list.textContent(), /Synthetic Kick/);
    replacement = false;
    await offline.locator("#snapshot-entry").selectOption("2");
    assert.match(await list.textContent(), /Synthetic Snare.*Main 2/s);
    assert.doesNotMatch(await list.textContent(), /Synthetic Kick|AES 5|Matrix 1/);
    const reading = new Promise(resolve => { readStarted = resolve; });
    holdNextRead = true;
    await page.evaluate(() => { refreshSnapshot(); });
    await reading;
    await offline.locator("#snapshot-remove").click();
    await offline.locator("#snapshot-empty").waitFor();
    assert.equal(await offline.locator("#snapshot-route-title").textContent(), "Saved routing graph");
    assert.equal(await offline.getByRole("button", { name: "Return to saved channel" }).isVisible(), false);
    assert.equal(await offline.locator("#snapshot-route-fit").isDisabled(), true);
    assert.equal(await offline.locator("#snapshot-analysis").isVisible(), false);
    releaseRead();
    await page.waitForTimeout(300);
    assert.equal(await offline.locator("#snapshot-analysis").isVisible(), false, "late reads cannot restore removed findings");
    await offline.locator("#snapshot-file").setInputFiles({ name: "synthetic.snap", mimeType: "application/octet-stream", buffer: Buffer.from("synthetic") });
    await offline.locator("#snapshot-import").click();
    await offline.locator("#snapshot-empty").waitFor({ state: "hidden" });
    await offline.locator('[data-pop-panel="snapshot-panel"]').click().catch(error => { if (!offline.isClosed()) throw error; });
    const [reopened] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-snapshot").click()]);
    await reopened.locator("#snapshot-empty").waitFor({ state: "hidden" });
    assert.ok(await page.evaluate(() => !!snapshotRouting?.routing.graph));
    assert.ok(requests.every(request => request.method === "GET" || request.url === "/api/snapshot"));
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
