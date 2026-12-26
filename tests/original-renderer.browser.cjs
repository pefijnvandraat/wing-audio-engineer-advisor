const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const test = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

test("original renderer accepts synthetic readings and clears expired spectrum", async () => {
  const bundle = fs.readFileSync("mix-visuals\\dist\\wing-original-visuals.js");
  const css = fs.readFileSync("mix-visuals\\dist\\music-universe-3d-frontend.css");
  const server = http.createServer((request, response) => {
    if (request.url === "/visual.js") return response.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle);
    if (request.url === "/visual.css") return response.writeHead(200, { "Content-Type": "text/css" }).end(css);
    if (request.url === "/") return response.writeHead(200, { "Content-Type": "text/html" }).end(
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/visual.css"><script src="/visual.js"></script><div id="stage" style="position:relative;width:1200px;height:720px"></div>');
    response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true,
      executablePath: process.env.BROWSER_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    const context = await browser.newContext({ viewport: { width: 1300, height: 800 } });
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await context.addInitScript(() => {
      window.AudioContext = class { constructor() { throw new Error("Audio capture or playback is forbidden in this fixture"); } };
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value() { throw new Error("Unexpected audio capture"); } });
    });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin);
    await page.evaluate(() => {
      window.visual = window.WingOriginalVisuals;
      window.visual.mount(document.getElementById("stage"));
      window.addEventListener("wing-visual-stale", () => { window.staleEvent = true; });
      window.frame = { sourceKey: "synthetic", mode: "universe", inputs: [
        { id: "1", label: "01 Synthetic Vocal", kind: "vocals", rmsDbfs: -18, peakDbfs: -6 },
        { id: "2", label: "02 Synthetic Drums", kind: "drums", rmsDbfs: -20, peakDbfs: -8 }
      ], pairs: [{ id: "foh", label: "FOH", leftDbfs: -15, rightDbfs: -17 }] };
      window.visual.update(window.frame);
    });
    await page.locator("canvas").first().waitFor();
    await page.getByText("01 Synthetic Vocal", { exact: true }).waitFor();
    await page.evaluate(() => { window.frame.mode = "soundstage"; window.visual.update(window.frame); });
    try {
      await page.getByText("FOH · L/R balance", { exact: true }).waitFor({ timeout: 10000 });
    } catch (error) {
      throw new Error(`Pair marker missing: ${JSON.stringify({ text: await page.locator("body").innerText(), errors })}`, { cause: error });
    }
    await page.evaluate(() => {
      window.frame.sourceKey = "demo";
      window.frame.demo = true;
      window.frame.inputs[0].kind = "guitar";
      window.frame.inputs[1].kind = "piano";
      window.visual.update(window.frame);
      window.demoTimer = setInterval(() => window.visual.update(window.frame), 500);
    });
    await page.getByText("01 Synthetic Vocal", { exact: true }).waitFor({ timeout: 10000 });
    await page.evaluate(() => { window.frame.mode = "spectrum"; window.visual.update(window.frame); });
    await page.getByRole("img", { name: /Frequency spectrum of SIMULATED demo mix/ }).waitFor({ timeout: 10000 });
    assert.equal(await page.locator('[data-testid="spectrum-source"] option').count(), 3);
    await page.waitForFunction(() => window.visual.diagnostic("spectrum")?.history?.slices >= 90, null, { timeout: 40000 });
    await page.evaluate(() => {
      const now = Date.now();
      const bins = Array.from({ length: 2049 }, (_, i) => ({
        frequencyHz: i * 48000 / 4096, levelDbfs: i === 85 ? -6 : "-Infinity"
      }));
      window.frame.mode = "spectrum";
      window.frame.demo = false;
      window.frame.sourceKey = "synthetic";
      clearInterval(window.demoTimer);
      window.frame.spectrum = { id: "1", label: "Synthetic Vocal", sampleRate: 48000, capturedAt: now, bins };
      window.visual.update(window.frame);
    });
    await page.getByRole("img", { name: /Frequency spectrum of Synthetic Vocal/ }).waitFor();
    await page.getByRole("img", { name: "Frequency spectrum. Nothing is loaded." }).waitFor({ timeout: 8000 });
    await page.waitForFunction(() => window.staleEvent === true);
    await page.evaluate(() => {
      window.frame.mode = "universe";
      window.frame.spectrum = null;
      window.frame.inputs = Array.from({ length: 48 }, (_, index) => ({
        id: String(index + 1), label: `${index + 1} Synthetic`, kind: "other", rmsDbfs: -24, peakDbfs: -12
      }));
      window.visual.update(window.frame);
      window.visual.select("37");
    });
    await page.getByText("37 Synthetic", { exact: true }).waitFor({ timeout: 20000 });
    await page.evaluate(() => window.visual.select("38"));
    await page.getByText("38 Synthetic", { exact: true }).waitFor({ timeout: 20000 });
    assert.ok(await page.locator(".instrument-label").count() < 10, "dense scenes only show selected or warning labels");
    await page.evaluate(() => { window.visual.unmount(); });
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
