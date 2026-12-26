const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const audioCode = html.slice(html.indexOf("    async function refreshAsioDevices()"),
  html.indexOf('    dashboardElement("wing-ip").addEventListener("input"'));
const consoleCode = html.slice(html.indexOf('    dashboardElement("wing-ip").addEventListener("input"'),
  html.indexOf('    dashboardElement("read-channel").addEventListener("click"'));
const monitorCode = html.slice(html.indexOf("    async function refreshMonitoring()"),
  html.indexOf("    async function refreshAudioHistory()"));
assert.ok(audioCode.includes('fetch("/api/audio/start"') && consoleCode.includes("/api/console/discover"));

test("direct file opening shows launch instructions without contacting a bridge", () => {
  const elements = {};
  const classes = new Set();
  const document = {
    body: { classList: { add: name => classes.add(name), contains: name => classes.has(name) } },
    getElementById(id) {
      return elements[id] ||= { hidden: true, parentElement: { addEventListener() {} },
        addEventListener() {}, insertBefore() {}, getContext() { return {}; } };
    }
  };
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const c = vm.createContext({ document, location: { protocol: "file:", search: "" }, URLSearchParams,
    window: { addEventListener() {} }, localStorage: { getItem() { return null; } },
    fetch() { throw new Error("File page must not contact a bridge"); },
    setInterval() { throw new Error("File page must not start polling"); }
  });
  vm.runInContext(script, c);
  assert.equal(classes.has("file-open"), true);
  assert.equal(elements["local-launch-warning"].hidden, false);
  assert.match(elements["bridge-state"].textContent, /not this file/);
  assert.match(html, /Start-WingAdvisor\.ps1/);
});

function setup(fetch) {
  const elements = {};
  const delays = [];
  function element(id) {
    if (!elements[id]) elements[id] = {
      value: "", textContent: "", className: "", disabled: false, hidden: false, options: [],
      classList: { toggle() {} }, setAttribute() {},
      replaceChildren(...options) { this.options = options; },
      add(option) { this.options.push(option); },
      addEventListener(event, fn) { this[event] = fn; }
    };
    return elements[id];
  }
  const context = vm.createContext({
    fetch, dashboardElement: element, document: { getElementById: element },
    AbortController, setTimeout: (fn, delay) => { delays.push(delay); fn(); },
    Option: function (text, value) { this.text = text; this.value = value; this.disabled = false; },
    spectrum: { setAttribute() {} }, selectedTitle: {}, selectedChannel: { number: 1, phase: 0 },
    demoChannels: [{ number: 1, name: "Demo", phase: 0 }],
    freshAudio: () => false, renderChannels() {}, updateLiveMeasurement() {}, renderHistory() {},
    consoleOnlyChannels: () => [], updateConsoleOnlyMeasurement() {}, drawLiveSpectrum() {},
    adviceChecklist: { items: new Map(), observe() {} }, renderAdvice() {},
    demoAvailable: () => false, demoCurrent: () => false, clearDemoAdvice() {}
  });
  vm.runInContext(`let audioState = null, audioStateRevision = 0, audioStateReadFailed = false, analysisRevision = 0, monitoringRevision = 0, audioCommandPending = false, audioActionError = "",
    wasAudioActive = false, monitorActionError = "", consoleMonitor = null,
    consoleObservations = [], consoleHistoryAvailable = false, consoleProcessing = [], historicalChanges = [],
    discovered = false, lastConsoleProbe = null, lastConsoleProbeFailure = null, wingIpEdited = false,
    consoleConnectAbort = null, consoleConnectRevision = 0, consoleReadPending = false, consoleReadAbort = null;`
    + audioCode + monitorCode + consoleCode, context);
  return { context, elements, element, delays };
}

function reply(data, ok = true) { return { ok, json: async () => data }; }
const stopped = { active: false, lastError: null, measurements: [] };

test("a delayed monitoring response cannot restore an older stopped state", async () => {
  let release, calls = 0;
  const t = setup(url => {
    if (url === "/api/console/history") return Promise.resolve(reply({ observations: [], processing: [], changes: [] }));
    if (url === "/api/console/monitor") {
      if (++calls === 1) return new Promise(resolve => { release = resolve; });
      return Promise.resolve(reply({ active: true, channels: [], ipAddress: "synthetic", lastSuccess: null, lastError: null }));
    }
    throw new Error("Unexpected request");
  });
  const old = t.context.refreshMonitoring();
  await t.context.refreshMonitoring();
  release(reply({ active: false, channels: [], lastError: "Old synthetic error" }));
  await old;
  assert.equal(vm.runInContext("consoleMonitor.active", t.context), true);
});

test("untouched default follows an already active monitor but edited and cleared values persist", async () => {
  let monitoredIp = "10.0.0.2";
  const t = setup(async url => {
    if (url === "/api/console/history") return reply({ observations: [], processing: [], changes: [] });
    if (url === "/api/console/monitor")
      return reply({ active: true, channels: [], ipAddress: monitoredIp, lastSuccess: null, lastError: null });
    throw new Error("Unexpected request");
  });
  t.element("wing-ip").value = "";
  await t.context.refreshMonitoring();
  assert.equal(t.element("wing-ip").value, "10.0.0.2");
  t.element("wing-ip").value = "10.0.0.9";
  t.element("wing-ip").input();
  monitoredIp = "10.0.0.3";
  await t.context.refreshMonitoring();
  assert.equal(t.element("wing-ip").value, "10.0.0.9");
  t.element("wing-ip").value = "";
  t.element("wing-ip").input();
  await t.context.refreshMonitoring();
  assert.equal(t.element("wing-ip").value, "");
});

test("driver refresh preserves a user's choice and distinguishes drivers from hardware", async () => {
  let names = ["Example ASIO"];
  const t = setup(async () => reply({ supported: true, devices: names }));
  t.element("asio-device").value = "Example ASIO";
  await t.context.refreshAsioDevices();
  assert.equal(t.elements["asio-device"].value, "Example ASIO");
  assert.match(t.elements["device-message"].textContent, /does not confirm USB device presence/);
  names = [];
  await t.context.refreshAsioDevices();
  assert.equal(t.elements["asio-device"].value, "Example ASIO");
  assert.equal(t.elements["asio-device"].options.at(-1).disabled, true);
  assert.match(t.elements["asio-device"].options.at(-1).text, /not currently listed/);
});

test("start failure survives subsequent polling and a retry is explicit", async () => {
  let starts = 0;
  const t = setup(async url => {
    if (url === "/api/audio/start") { starts++; return reply({ error: "Selected input count exceeds driver support." }, false); }
    return reply(stopped);
  });
  t.element("asio-device").value = "Example ASIO";
  t.element("asio-channels").value = "48";
  t.element("asio-rate").value = "48000";
  await t.elements["asio-start"].click();
  await t.context.refreshAudioState();
  assert.match(t.elements["capture-message"].textContent, /input count exceeds/);
  assert.equal(t.elements["capture-message"].className, "status error");
  assert.equal(t.elements["audio-state-pill"].textContent, "Audio: capture stopped");
  assert.equal(starts, 1);
});

test("polling cannot permit a duplicate start while a request is pending", async () => {
  let finish;
  let starts = 0;
  const t = setup(url => url === "/api/audio/start"
    ? (starts++, new Promise(resolve => { finish = resolve; })) : Promise.resolve(reply(stopped)));
  const pending = t.elements["asio-start"].click();
  await t.context.refreshAudioState();
  assert.equal(t.elements["asio-start"].disabled, true);
  await t.elements["asio-start"].click();
  assert.equal(starts, 1);
  finish(reply({ error: "Synthetic failure" }, false));
  await pending;
  assert.match(t.elements["capture-message"].textContent, /Synthetic failure/);
});

test("a delayed status response cannot replace a newer capture state", async () => {
  let release;
  const t = setup(() => new Promise(resolve => { release = resolve; }));
  const pending = t.context.refreshAudioState();
  vm.runInContext('audioStateRevision++; audioState = { active: true, measurements: [] }', t.context);
  release(reply(stopped));
  await pending;
  assert.equal(vm.runInContext("audioState.active", t.context), true);
});

test("capture distinguishes waiting from fresh input and stale samples", async () => {
  let state = { active: true, lastError: null, measurements: [], inputChannels: 2, sampleRate: 48000 };
  const t = setup(async () => reply(state));
  await t.context.refreshAudioState();
  assert.equal(t.elements["audio-state-pill"].textContent, "Audio: waiting for samples");
  state = { ...state, measurements: [{}, {}] };
  await t.context.refreshAudioState();
  assert.equal(t.elements["audio-state-pill"].textContent, "Audio: waiting for fresh samples");
  t.context.freshAudio = () => true;
  await t.context.refreshAudioState();
  assert.match(t.elements["audio-state-pill"].textContent, /live ASIO/);
});

test("successful probe remains separate from monitoring and is invalidated on address edit", async () => {
  const t = setup(async url => url.startsWith("/api/console/discover")
    ? reply({ name: "Example", model: "Example", firmware: "3.1-0-gabcdef12:release", firmwareCompatibility: "documented" })
    : url === "/api/console/monitor"
      ? reply({ active: false }) : url.startsWith("/api/console/channels/")
        ? reply({ channel: Number(url.match(/channels\/(\d+)/)[1]), name: "Synthetic", nameRetrievedAt: new Date().toISOString() })
        : reply({ observations: [], processing: [], changes: [] }));
  t.element("wing-ip").value = "192.168.10.2";
  await t.elements.discover.click();
  await t.context.refreshMonitoring();
  assert.equal(t.elements["probe-state"].textContent, "Console test: replied · firmware documented");
  assert.equal(t.elements["console-state"].textContent, "Console: monitoring off");
  assert.equal(t.elements["read-channel"].disabled, false);
  assert.match(t.elements["live-message"].textContent, /names read once/);
  t.elements["wing-ip"].input();
  assert.equal(t.elements["read-channel"].disabled, true);
  assert.match(t.elements["probe-state"].textContent, /not run/);
});

test("connect reads 40 names once in order, and does not start monitoring", async () => {
  const calls = [];
  const t = setup(async url => {
    calls.push(url);
    if (url.startsWith("/api/console/discover")) return reply({ firmwareCompatibility: "documented" });
    if (url === "/api/console/monitor") return reply({ active: false });
    const channel = Number(url.match(/channels\/(\d+)/)?.[1]);
    return reply({ channel, name: `Example ${channel}`, nameRetrievedAt: new Date().toISOString() });
  });
  t.element("wing-ip").value = "10.0.0.2";
  await t.elements.discover.click();
  assert.equal(calls.length, 42);
  assert.deepEqual(calls.slice(2).map(url => Number(url.match(/channels\/(\d+)/)[1])),
    Array.from({ length: 40 }, (_, i) => i + 1));
  assert.equal(vm.runInContext("consoleObservations.length", t.context), 40);
  assert.equal(t.delays.length, 39);
  assert.ok(t.delays.every(delay => delay === 100));
  assert.ok(calls.every(url => !url.includes("/monitor/start")));
  assert.match(t.elements["live-message"].textContent, /start monitoring for ongoing updates/);
});

test("connect reuses healthy monitoring and avoids reads on unverified firmware", async () => {
  for (const documented of [true, false]) {
    const calls = [];
    const t = setup(async url => {
      calls.push(url);
      return url.startsWith("/api/console/discover")
        ? reply({ firmwareCompatibility: documented ? "documented" : "unverified" })
        : reply({ active: true, ipAddress: "10.0.0.2", channels: [1, 2], lastSuccess: new Date().toISOString() });
    });
    t.element("wing-ip").value = "10.0.0.2";
    await t.elements.discover.click();
    assert.ok(calls.every(url => !url.includes("/channels/")));
    assert.equal(calls.length, documented ? 2 : 1);
    if (documented) assert.match(t.elements["live-message"].textContent, /Existing monitoring supplies names/);
    else assert.equal(t.elements["read-channel"].disabled, true);
  }
});

test("connect reads only the selected address when another console is monitored", async () => {
  const calls = [];
  const t = setup(async url => {
    calls.push(url);
    if (url.startsWith("/api/console/discover")) return reply({ firmwareCompatibility: "documented" });
    if (url === "/api/console/monitor") return reply({ active: true, ipAddress: "10.0.0.3", channels: [1], lastSuccess: new Date().toISOString() });
    const channel = Number(url.match(/channels\/(\d+)/)[1]);
    return reply({ channel, name: "Synthetic", nameRetrievedAt: new Date().toISOString() });
  });
  t.element("wing-ip").value = "10.0.0.2";
  await t.elements.discover.click();
  assert.equal(calls.filter(url => url.includes("/channels/")).length, 40);
  assert.ok(calls.filter(url => url.includes("/channels/")).every(url => url.endsWith("?ip=10.0.0.2")));
});

test("an unhealthy monitor is not supplemented with duplicate reads", async () => {
  const calls = [];
  const t = setup(async url => {
    calls.push(url);
    return url.startsWith("/api/console/discover")
      ? reply({ firmwareCompatibility: "documented" })
      : reply({ active: true, ipAddress: "10.0.0.2", channels: [1], lastError: "Synthetic problem" });
  });
  t.element("wing-ip").value = "10.0.0.2";
  await t.elements.discover.click();
  assert.equal(calls.length, 2);
  assert.match(t.elements["live-message"].textContent, /not healthy/);
  assert.match(t.elements["probe-state"].textContent, /replied/);
});

test("address edits cancel an in-flight read and duplicate clicks cannot start another pass", async () => {
  let release;
  const calls = [];
  const t = setup(url => {
    calls.push(url);
    if (url.startsWith("/api/console/discover")) return Promise.resolve(reply({ firmwareCompatibility: "documented" }));
    if (url === "/api/console/monitor") return Promise.resolve(reply({ active: false }));
    return new Promise(resolve => { release = resolve; });
  });
  t.element("wing-ip").value = "10.0.0.2";
  const pending = t.elements.discover.click();
  while (!release) await Promise.resolve();
  await t.elements.discover.click();
  t.elements["wing-ip"].value = "10.0.0.3";
  t.elements["wing-ip"].input();
  release(reply({ channel: 1, name: "Old", nameRetrievedAt: new Date().toISOString() }));
  await pending;
  assert.equal(calls.length, 3);
  assert.equal(vm.runInContext("consoleObservations.length", t.context), 0);
  assert.match(t.elements["live-message"].textContent, /Address changed/);
  assert.equal(t.elements["read-channel"].disabled, true);
});

test("failed name reads surface the error and invalidate partial results", async () => {
  const t = setup(async url => {
    if (url.startsWith("/api/console/discover")) return reply({ firmwareCompatibility: "documented" });
    if (url === "/api/console/monitor") return reply({ active: false });
    const channel = Number(url.match(/channels\/(\d+)/)[1]);
    return channel === 2 ? reply({ error: "Synthetic read failure" }, false)
      : reply({ channel, name: "Temporary", nameRetrievedAt: new Date().toISOString() });
  });
  t.element("wing-ip").value = "10.0.0.2";
  await t.elements.discover.click();
  assert.match(t.elements["live-message"].textContent, /Synthetic read failure/);
  assert.equal(t.elements["live-message"].className, "status error");
  assert.equal(vm.runInContext("lastConsoleProbe", t.context), null);
});
