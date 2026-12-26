const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const test = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

test("routing zoom remains visible with a large foreground popup and after resizing", async () => {
  const html = fs.readFileSync(process.env.ROUTING_HTML || "index.html", "utf8");
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(request.method);
    if (request.method !== "GET") return response.writeHead(405).end();
    if (request.url === "/") { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return response.end(html); }
    const fixtures = {
      "/api/healthz": { status: "ready", copilotChat: "enabled" },
      "/api/audio/devices": { supported: true, devices: [] },
      "/api/audio/state": { active: false, lastError: null, measurements: [] },
      "/api/audio/mappings": { deviceName: "", mappings: [] },
      "/api/console/monitor": { active: false, channels: [], lastError: null },
      "/api/console/history": { observations: [], processing: [], changes: [] },
      "/api/advice/history": { status: {}, reviewVersion: 2, entries: [] },
      "/api/audio/history?limit=360": { status: {}, entries: [] },
      "/api/snapshot": { snapshot: null, comparisons: [] },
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
    const context = await browser.newContext({ viewport: { width: 800, height: 700 } });
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const errors = [];
    context.on("page", child => child.on("pageerror", error => errors.push(error.message)));
    const dashboard = await context.newPage();
    await dashboard.goto(origin);
    await dashboard.waitForFunction(() => demoCurrent());
    async function openRouting(owner) {
      await owner.evaluate(() => {
        const open = window.open;
        window.open = function (url, name, features) {
          window.lastWindowFeatures = features;
          return open.call(this, url, name, features);
        };
      });
      await owner.locator("#channels .channel").first().locator(".channel-select").click({ button: "right" });
      const [popup] = await Promise.all([context.waitForEvent("page"), owner.getByRole("menuitem", { name: "Routing" }).click()]);
      await popup.getByRole("list", { name: "Route details" }).getByText(/Main 1/).waitFor();
      await popup.waitForTimeout(100);
      const request = await owner.evaluate(() => ({ features: window.lastWindowFeatures,
        width: screen.availWidth, height: screen.availHeight }));
      assert.match(request.features, new RegExp(`width=${request.width},height=${request.height}`));
      return popup;
    }
    async function inspect(popup) {
      const name = await popup.evaluate(() => window.name);
      return dashboard.evaluate(name => {
        const state = [...inspectorWindows.values()].find(item => item.popup.name === name), graph = state.routing.graph;
        if (!graph) return { failed: state.routing.failed, help: state.routing.help.textContent, owner: typeof state.popup.cytoscape,
          graph, key: state.key, source: state.source.textContent, topology: state.routing.topology,
          hasCanvas: !!state.routing.stage.querySelector("canvas") };
        const node = graph.getElementById("channel"), rect = state.routing.stage.getBoundingClientRect();
        return { owner: typeof state.popup.cytoscape, zoom: graph.zoom(), pan: graph.pan(), position: node.renderedPosition(),
          width: node.renderedWidth(), stageWidth: rect.width, stageHeight: rect.height, failed: state.routing.failed };
      }, name);
    }
    async function check(popup, suffix) {
      const name = await popup.evaluate(() => window.name);
      async function waitForGraphResize() {
        await dashboard.waitForFunction(name => {
          const view = [...inspectorWindows.values()].find(item => item.popup.name === name)?.routing;
          return view && view.width === view.stage.clientWidth && view.height === view.stage.clientHeight;
        }, name);
      }
      await popup.setViewportSize({ width: 600, height: 650 });
      await waitForGraphResize();
      const small = await inspect(popup);
      assert.ok(small.width, JSON.stringify(small));
      assert.equal(small.failed, false, small.help);
      assert.equal(small.owner, "function");
      await popup.setViewportSize({ width: 1600, height: 900 });
      await waitForGraphResize();
      await popup.bringToFront();
      await popup.waitForTimeout(300);
      const large = await inspect(popup);
      assert.ok(large.stageWidth > small.stageWidth * 2, JSON.stringify({ small, large }));
      assert.ok(large.stageHeight > small.stageHeight);
      assert.ok(Math.abs((large.position.x - small.position.x) - (large.stageWidth - small.stageWidth) / 2) < 3,
        JSON.stringify({ small, large }));
      const box = await popup.locator(".routing-graph").boundingBox();
      const beforeImage = await popup.locator(".routing-graph").screenshot();
      await popup.getByRole("button", { name: "Zoom in" }).click();
      const zoomed = await inspect(popup);
      assert.ok(zoomed.width > large.width * 1.15, "the rendered node visibly grows");
      const expectedX = box.width / 2 + (large.position.x - box.width / 2) * (zoomed.zoom / large.zoom);
      assert.ok(Math.abs(zoomed.position.x - expectedX) < 3, "button zoom is anchored at the graph center");
      assert.notDeepEqual(await popup.locator(".routing-graph").screenshot(), beforeImage, "the drawn graph changes");
      await popup.waitForTimeout(1200);
      assert.ok(Math.abs((await inspect(popup)).zoom - zoomed.zoom) < .001, "polling does not reset zoom");
      await popup.getByRole("button", { name: "Zoom out" }).click();
      const afterOut = await inspect(popup);
      assert.ok(afterOut.width < zoomed.width);
      await popup.mouse.move(box.x + box.width * .7, box.y + box.height * .6);
      await popup.mouse.wheel(0, -250);
      await popup.waitForTimeout(300);
      const wheel = await inspect(popup);
      assert.ok(wheel.width > afterOut.width, "wheel zoom changes the visible node size");
      await popup.getByRole("button", { name: "Fit graph" }).click();
      const fit = await inspect(popup);
      assert.ok(fit.position.x >= 0 && fit.position.x <= fit.stageWidth);
      await popup.setViewportSize({ width: 600, height: 650 });
      await popup.setViewportSize({ width: 1600, height: 900 });
      await popup.getByRole("button", { name: "Zoom in" }).click();
      assert.ok((await inspect(popup)).width > fit.width);
      if (process.env.ROUTING_FULLSCREEN_SCREENSHOT && suffix === "main") {
        await popup.getByRole("button", { name: "Fit graph" }).click();
        await popup.screenshot({ path: process.env.ROUTING_FULLSCREEN_SCREENSHOT });
      }
      await popup.close();
    }
    await check(await openRouting(dashboard), "main");
    const [overview] = await Promise.all([dashboard.waitForEvent("popup"), dashboard.locator('[data-pop-panel="channels-panel"]').click()]);
    await check(await openRouting(overview), "detached");
    assert.ok(requests.every(method => method === "GET"));
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
