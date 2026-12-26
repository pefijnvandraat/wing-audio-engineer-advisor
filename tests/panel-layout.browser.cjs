const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const test = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

test("resizing and independent panel windows share one synthetic dashboard", async () => {
  const requests = [];
  let peak = -12;
  let conflictOnce = true;
  let fakeSnapshot = null;
  const syntheticSnapshot = { format: "snapshot.8", creatorFirmware: "synthetic", channels: [
    { channel: 1, fields: { name: "Synthetic One" } }, { channel: 2, fields: { name: "Synthetic Two" } }
  ], usbMode: "2/2", assignedUsbOutputs: 0, unknownUsbOutputs: 0, usbOutputs: [], mainOutputs: [],
    rawDocument: { ae_data: { ch: { 1: { name: "Synthetic One" }, 2: { name: "Synthetic Two" } },
      main: { 1: { name: "Synthetic Main" } } } } };
  const entry = { id:"synthetic-entry", captureId:"synthetic", group:"LEVEL", kind:"PEAK", input:1, relatedInput:null,
    status:"NEW", severity:"HIGH", evidence:"Peak 0 dBFS; 2 samples near full scale.", message:"Synthetic warning",
    firstSeenAt:new Date().toISOString(), lastSeenAt:new Date().toISOString(), version:0 };
  const html = fs.readFileSync("index.html", "utf8")
    .replace("<body>", `<body><div style="position:fixed;top:0;right:0;z-index:9999;background:#703b00;color:white;text-align:center;padding:8px;font-weight:bold">SYNTHETIC TEST DATA ONLY — NO MIXER OR LIVE AUDIO</div>`)
    .replace("</body>", `<script>
      setTimeout(() => {
        const now = Date.now();
        const timestamp = new Date(now).toISOString();
        adviceChecklist.items.clear();
        adviceChecklist.capture = null;
        adviceChecklist.groups = {LEVEL: null, SPECTRAL: null};
        const advice = [{kind:"PEAK",input:1,severity:"HIGH",source:"ASIO input samples",
          observedAt:timestamp,message:"Synthetic warning",evidence:"Peak 0 dBFS; 2 samples near full scale.",
          suggestedAction:"Check the input signal."}];
        adviceChecklist.observe({active:true,captureId:"synthetic",continuityEpoch:0,updatedAt:timestamp,
          adviceEvaluatedAt:timestamp,spectrumEvaluatedAt:timestamp,advice}, now);
        renderAdvice(true);
      }, 500);
    </script></body>`);
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    if (request.url === "/api/snapshot" && ["POST", "DELETE"].includes(request.method)) {
      request.resume();
      fakeSnapshot = request.method === "POST" ? syntheticSnapshot : null;
      response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    if (request.method === "POST" && request.url === "/api/advice/synthetic-entry/status") {
      let body = "";
      request.on("data", chunk => { body += chunk; });
      request.on("end", () => {
        const action = JSON.parse(body);
        response.setHeader("Content-Type", "application/json");
        if (conflictOnce) { conflictOnce = false; entry.version++; response.writeHead(409).end(JSON.stringify({error:"Changed"})); return; }
        if (action.expectedVersion !== entry.version) { response.writeHead(409).end(JSON.stringify({error:"Changed"})); return; }
        entry.status = action.status;
        entry.version++;
        entry.acknowledgedSeverity = entry.severity;
        entry.acknowledgedMetric = 0;
        response.end(JSON.stringify(entry));
      });
      return;
    }
    if (request.method !== "GET") return response.writeHead(405).end();
    if (request.url === "/" || request.url.startsWith("/?view=chat")) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return response.end(html);
    }
    const now = new Date().toISOString();
    if (request.url === "/api/audio/state") { entry.lastSeenAt = now; entry.version++; }
    if (/^\/api\/audio\/spectrum\/[1-4]$/.test(request.url)) {
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return response.end(JSON.stringify({ input: Number(request.url.split("/").pop()), capturedAt: now, sampleRate: 48000,
        bins: Array.from({ length: 2049 }, (_, i) => ({ levelDbfs: -50 + 20 * Math.sin(i / 100) })) }));
    }
    const fixtures = {
      "/api/healthz": { status: "ready", copilotChat: "enabled" },
      "/api/audio/devices": { supported: true, devices: ["Synthetic ASIO"] },
      "/api/audio/state": { active: true, deviceName: "Synthetic ASIO", inputChannels: 4, sampleRate: 48000,
        bufferFrames: 256, overruns: 0, lastError: null, updatedAt: now,
        measurements: Array.from({ length: 4 }, () => ({ peakDbfs: peak, rmsDbfs: -20 })),
        advice: [{kind:"PEAK", input:1, severity:"HIGH", source:"ASIO input samples", observedAt:now,
          message:"Synthetic warning", evidence:"Peak 0 dBFS; 2 samples near full scale.", suggestedAction:"Check the input signal."},
          {kind:"POSSIBLE_FEEDBACK_GROWTH", input:1, severity:"WARNING", source:"ASIO input FFT", observedAt:now,
          message:"Synthetic growing tone", evidence:"Relative narrow-band level proxy rose approximately 5 dB across 3 windows.",
          suggestedAction:"Listen and check the monitor path."}],
        adviceEvaluatedAt: now, spectrumEvaluatedAt: now, captureId: "synthetic", continuityEpoch: 0 },
      "/api/audio/mappings": { deviceName: "", mappings: [] },
      "/api/console/monitor": { active: false, channels: [] },
      "/api/console/history": { observations: [], processing: [], changes: [] },
      "/api/advice/history": { status: { lastError: null }, reviewVersion: 2, entries: [entry] },
      "/api/audio/history?limit=360": { status: {}, entries: [] },
      "/api/snapshot": { snapshot: fakeSnapshot, comparisons: [] },
      "/api/advisor/settings": { peakThresholds: { warningDbfs: -6, criticalDbfs: -3 } },
      "/api/change-comparisons": [],
      "/api/demo/advice": { advice: [] }
    };
    response.writeHead(request.url in fixtures ? 200 : 404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(fixtures[request.url] || {}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true,
      executablePath: process.env.BROWSER_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" });
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const errors = [];
    context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
    const page = await context.newPage();
    const popupRequests = [];
    context.on("request", request => { if (request.frame().page() !== page) popupRequests.push(request.url()); });
    await page.goto(origin);
    await page.locator("#channels .channel").nth(2).waitFor();
    assert.equal(await page.locator("#advice-panel").isVisible(), false);
    assert.equal(await page.locator("#chat").isVisible(), true);
    assert.equal(await page.locator("#chat-consent, #chat-audio-consent").count(), 0);
    const firstChannel = page.locator("#channels .channel").first();
    const count = firstChannel.locator(".critical");
    const feedbackButton = firstChannel.getByRole("button", { name: /Possible feedback/ });
    const clipButton = firstChannel.getByRole("button", { name: /Clipping risk/ });
    await feedbackButton.waitFor();
    await clipButton.waitFor();
    assert.equal(await page.locator("#selected-panel").isVisible(), false);
    await count.focus();
    await page.waitForTimeout(600);
    assert.equal(await count.evaluate(element => element === document.activeElement), true, "refresh preserves focused count");
    const [advice] = await Promise.all([page.waitForEvent("popup"), count.click()]);
    assert.equal(await advice.locator("#advice-critical .advice-item").count(), 2);
    assert.match(await advice.locator("#advice-filter-status").textContent(), /critical.*input 1/i);
    assert.equal(await page.locator("#selected-panel").isVisible(), false);
    await feedbackButton.click();
    assert.equal(await advice.locator("#advice-critical .advice-item").count(), 1);
    assert.match(await advice.locator("#advice-critical").textContent(), /feedback/i);
    assert.equal(await page.locator("#selected-panel").isVisible(), false);
    await clipButton.click();
    assert.equal(await advice.locator("#advice-critical .advice-item").count(), 1);
    assert.match(await advice.locator("#advice-critical").textContent(), /peak|clipping/i);
    await page.locator("#open-advice").click();
    assert.equal(context.pages().length, 2, "top button focuses the existing advice window");
    assert.match(await advice.locator("#advice-filter-status").textContent(), /all advice/i);
    const thirdChannel = page.locator("#channels .channel-select").nth(2);
    await thirdChannel.click();
    assert.equal(await thirdChannel.getAttribute("aria-pressed"), "true");
    await thirdChannel.focus();
    await page.keyboard.press("Space");
    assert.equal(await thirdChannel.getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("#selected-empty").isVisible(), true);
    assert.equal(await page.locator("#selected-panel").isVisible(), false);
    await page.waitForTimeout(600);
    assert.equal(await thirdChannel.getAttribute("aria-pressed"), "false");
    await feedbackButton.click();
    assert.equal(await page.locator("#selected-empty").isVisible(), true, "advice does not select a channel");
    await page.locator("#open-advice").click();
    await page.locator("#channels .channel-select").nth(1).click();
    assert.match(await page.locator("#selected-title").textContent(), /02/);
    await thirdChannel.click();
    const mainAdvice = advice.locator("#advice-critical .advice-item").first();
    await mainAdvice.getByRole("button", { name: "Monitor", exact: true }).click();
    await mainAdvice.getByText("Monitoring saved in local history. Pinned here for follow-up.").waitFor();
    assert.match(await mainAdvice.textContent(), /Pinned.*Monitoring/s);
    await advice.locator("#advice-history-toggle").click();
    const historyEntry = advice.locator("#tracked-advice > div").first();
    await historyEntry.getByRole("button", { name: "Acknowledge", exact: true }).click();
    await historyEntry.getByText(/ACKNOWLEDGED/).waitFor();
    assert.match(await mainAdvice.textContent(), /Acknowledged/);
    await advice.locator("#advice-history-toggle").click();
    await mainAdvice.getByRole("button", { name: "Unpin", exact: true }).click();

    const left = page.locator("#channels-panel");
    async function dragGrip(owner, element, dx, dy) {
      await element.evaluate(node => node.scrollIntoView({ block: "end", inline: "nearest" }));
      const before = await element.boundingBox();
      await owner.mouse.move(before.x + before.width - 4, before.y + before.height - 4);
      await owner.mouse.down();
      await owner.mouse.move(before.x + before.width - 4 + dx, before.y + before.height - 4 + dy, { steps: 8 });
      await owner.mouse.up();
      return { before, after: await element.boundingBox() };
    }
    for (const element of [left, page.locator("#selected-panel"), page.locator("#chat-question")]) {
      let size = await dragGrip(page, element, -60, 0);
      assert.ok(size.after.width < size.before.width - 30, "corner grip changes width sideways");
      assert.ok(Math.abs(size.after.height - size.before.height) < 3, "sideways drag preserves height");
      size = await dragGrip(page, element, 0, 40);
      assert.ok(size.after.height > size.before.height + 20, `corner grip changes height vertically: ${JSON.stringify(size)}`);
      assert.ok(Math.abs(size.after.width - size.before.width) < 3, "vertical drag preserves width");
      size = await dragGrip(page, element, -30, 30);
      assert.ok(size.after.width < size.before.width - 15 && size.after.height > size.before.height + 15,
        `diagonal drag changes both dimensions: ${JSON.stringify(size)}`);
    }
    if (process.env.RESIZE_SCREENSHOT) await page.screenshot({ path: process.env.RESIZE_SCREENSHOT });
    await page.locator("#layout-reset").click();
    assert.equal(await page.locator("#chat-question").evaluate(element => element.style.width), "");
    assert.equal(await page.locator("#selected-panel").evaluate(element => element.style.width), "");
    const initialWidth = (await left.boundingBox()).width;
    const divider = page.locator("#divider-left");
    const box = await divider.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 70, box.y + 40, { steps: 6 });
    await page.mouse.up();
    assert.ok((await left.boundingBox()).width > initialWidth + 40, "drag widens the first panel");
    const beforeKey = (await left.boundingBox()).width;
    await divider.focus();
    await page.keyboard.press("ArrowLeft");
    assert.ok((await left.boundingBox()).width < beforeKey - 10, "keyboard resizes the panel");
    const oldHeight = (await left.boundingBox()).height;
    await left.locator('[data-height-step="-1"]').click();
    assert.ok((await left.boundingBox()).height < oldHeight - 40, "height buttons resize the panel");
    await page.locator('#selected-panel [data-height-step="-1"]').click();
    assert.notEqual(await page.locator("#selected-panel").evaluate(element => element.style.height), "");
    await page.locator("#layout-reset").click();
    assert.ok(Math.abs((await left.boundingBox()).width - initialWidth) < 3, "reset restores default widths");

    assert.match(await page.locator("#selected-title").textContent(), /03/);
    const [channels] = await Promise.all([page.waitForEvent("popup"), page.locator('[data-pop-panel="channels-panel"]').click()]);
    const [selected] = await Promise.all([page.waitForEvent("popup"), page.locator('[data-pop-panel="selected-panel"]').click()]);
    await channels.locator("#channels .channel-select").nth(3).click();
    await selected.waitForFunction(() => document.getElementById("selected-title").textContent.includes("04"));
    peak = -9;
    await selected.waitForFunction(() => document.getElementById("peak").textContent.includes("-9.0"));
    await page.waitForFunction(() => liveSpectrum?.input === 4);
    await selected.waitForFunction(() => {
      const canvas = document.getElementById("spectrum");
      return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some(value => value !== 0);
    });
    const snapshotButton = page.getByRole("button", { name: "Wing Routing Viewer", exact: true });
    const [snapshot] = await Promise.all([page.waitForEvent("popup"), snapshotButton.click()]);
    assert.equal(await snapshot.title(), "Offline WING snapshot · saved routing (historical) - WING Advisor");
    assert.equal(await snapshot.locator("#snapshot-file").isVisible(), true);
    await snapshot.locator("#snapshot-file").setInputFiles({ name: "synthetic.snap", mimeType: "application/json", buffer: Buffer.from("{}") });
    await snapshot.locator("#snapshot-import").click();
    await snapshot.locator("#snapshot-entry").locator('option[value="2"]').waitFor({ state: "attached" });
    await snapshot.locator("#snapshot-entry").selectOption("2");
    assert.match(await snapshot.locator("#snapshot-raw").textContent(), /Synthetic Two/);
    await page.locator("#open-snapshot").click();
    assert.equal(context.pages().length, 5, "snapshot and advice each use a single window");
    await snapshot.locator('[data-pop-panel="snapshot-panel"]').click();
    assert.equal(await page.locator("#snapshot-panel").isVisible(), false);
    const [snapshotAgain] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-snapshot").click()]);
    assert.equal(await snapshotAgain.locator("#snapshot-entry").inputValue(), "2");
    assert.match(await snapshotAgain.locator("#snapshot-raw").textContent(), /Synthetic Two/);
    await snapshotAgain.locator("#snapshot-remove").click();
    await snapshotAgain.getByText("No saved channel loaded.").waitFor();
    await snapshotAgain.close();
    assert.equal(await advice.locator("#chat").count(), 0, "Chat is not moved into the advice window");
    assert.equal(await advice.locator("#snapshot-file").count(), 0);
    assert.match(await selected.locator(".demo-banner").textContent(), /LIVE|CAPTURE|DEMO|SIMULATED/i);
    const item = advice.locator("#advice-critical .advice-item").first();
    await item.getByRole("button", { name: "Pin", exact: true }).click();
    await item.getByRole("button", { name: "Unpin", exact: true }).waitFor();
    await item.getByRole("button", { name: "Monitor", exact: true }).click();
    await item.getByText("Monitoring saved in local history. Pinned here for follow-up.").waitFor();
    await advice.locator("#advice-pause").click();
    assert.match(await advice.locator("#advice-pause").textContent(), /Resume/);
    await channels.locator("#channels .channel").first().getByRole("button", { name: /Possible feedback/ }).click();
    assert.equal(await advice.locator("#advice-critical .advice-item").count(), 1);
    assert.match(await advice.locator("#advice-critical").textContent(), /feedback/i);
    assert.match(await selected.locator("#selected-title").textContent(), /04/);
    await advice.locator("#advice-clear-filter").click();
    const fourthChannel = channels.locator("#channels .channel-select").nth(3);
    await fourthChannel.focus();
    await Promise.all([selected.waitForEvent("close"), channels.keyboard.press("Enter")]);
    assert.equal(await fourthChannel.getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("#selected-empty").isVisible(), true);
    assert.equal(await page.locator("#chat").isVisible(), true);
    await page.waitForTimeout(600);
    assert.equal(await fourthChannel.getAttribute("aria-pressed"), "false");
    await fourthChannel.click();
    assert.match(await page.locator("#selected-title").textContent(), /04/);
    await channels.close();
    await page.locator("#channels-panel").waitFor();
    await advice.locator('[data-pop-panel="advice-panel"]').click();
    assert.equal(await page.locator("#advice-panel").isVisible(), false);
    assert.equal(context.pages().length, 1, "panel windows close on return");
    const [reopened] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-advice").click()]);
    await reopened.locator("#advice-critical").getByRole("button", { name: "Unpin", exact: true }).waitFor();
    assert.match(await reopened.locator("#advice-pause").textContent(), /Resume/);
    await reopened.locator("#advice-pause").click();
    await reopened.close();

    await page.evaluate(() => { window.savedOpen = window.open; window.open = () => null; });
    await page.locator('[data-pop-panel="channels-panel"]').click();
    assert.match(await page.locator("#layout-status").textContent(), /blocked/i);
    await page.locator("#open-advice").click();
    assert.match(await page.locator("#layout-status").textContent(), /blocked/i);
    await page.locator("#open-snapshot").click();
    assert.match(await page.locator("#layout-status").textContent(), /blocked/i);
    await page.evaluate(() => { window.open = window.savedOpen; });
    await page.setViewportSize({ width: 600, height: 900 });
    assert.equal(await divider.isVisible(), false);
    const leftBox = await left.boundingBox();
    const selectedBox = await page.locator("#selected-panel").boundingBox();
    assert.ok(selectedBox.y > leftBox.y + leftBox.height - 1, "small screens stack panels");
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.evaluate(() => { document.getElementById("layout-status").textContent = ""; });
    if (process.env.LAYOUT_SCREENSHOT) await page.screenshot({ path: process.env.LAYOUT_SCREENSHOT });
    assert.deepEqual(errors, [], "no uncaught page errors");
    assert.deepEqual(popupRequests, [], "panel windows do not poll or request data");
    assert.ok(requests.every(request => request.method === "GET" ||
      (request.method === "POST" && request.url === "/api/advice/synthetic-entry/status") ||
      (["POST", "DELETE"].includes(request.method) && request.url === "/api/snapshot")),
      "only synthetic reviews and snapshot operations may be written");
    assert.equal(requests.filter(request => request.url === "/").length, 1, "pop-outs do not load another dashboard");
    const chatRequests = [];
    let releaseFirstChat;
    await context.route("**/api/chat", async route => {
      chatRequests.push(JSON.parse(route.request().postData()));
      if (chatRequests.length === 1) await new Promise(resolve => { releaseFirstChat = resolve; });
      await route.fulfill({ json: { response: "Synthetic answer" } });
    });
    const question = page.locator("#chat-question");
    assert.equal(await page.locator("#chat-send").count(), 0);
    await question.fill("Synthetic");
    await question.press("Shift+Enter");
    await question.pressSequentially("question");
    assert.equal(await question.inputValue(), "Synthetic\nquestion");
    const firstRequest = page.waitForRequest("**/api/chat");
    await question.press("Enter");
    await firstRequest;
    await page.locator("#chat-message").getByText("Sending…").waitFor();
    await question.press("Enter");
    await question.evaluate(element => {
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true }));
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
    });
    assert.equal(chatRequests.length, 1);
    assert.equal(typeof releaseFirstChat, "function");
    releaseFirstChat();
    await page.locator("#chat-response").getByText("Synthetic answer").waitFor();
    await question.evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", repeat: true, bubbles: true, cancelable: true
    })));
    await page.locator("#layout-reset").focus();
    await page.keyboard.press("Enter");
    assert.deepEqual(chatRequests, [{ question: "Synthetic\nquestion", consent: true, includeAudio: true }]);
    const [chat] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-chat").click()]);
    await chat.locator("#chat-question").waitFor();
    const chatResize = await dragGrip(chat, chat.locator("#chat-question"), -80, 45);
    assert.ok(chatResize.after.width < chatResize.before.width - 40 && chatResize.after.height > chatResize.before.height + 20,
      "separate Chat window resizes in both directions");
    await page.locator("#layout-reset").click();
    assert.equal(await chat.locator("#chat-question").evaluate(element => element.style.width), "");
    assert.equal(await chat.locator("#chat-question").evaluate(element => element.style.height), "");
    assert.equal(await chat.locator("#chat-consent, #chat-audio-consent").count(), 0);
    assert.equal(await chat.locator("#chat-send").count(), 0);
    await chat.locator("#chat-question").fill("Another synthetic question");
    await chat.locator("#chat-question").press("Enter");
    await chat.locator("#chat-response").getByText("Synthetic answer").waitFor();
    assert.equal(chatRequests.length, 2);
    await chat.close();
    const [lastPopup] = await Promise.all([page.waitForEvent("popup"), page.locator("#open-advice").click()]);
    await page.close();
    if (!lastPopup.isClosed()) await lastPopup.waitForEvent("close", { timeout: 5000 });
    assert.equal(lastPopup.isClosed(), true, "closing the owner also closes its panel windows");
    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
