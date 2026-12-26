const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const helpers = html.slice(html.indexOf("    function freshAudio()"), html.indexOf("    function instrumentGuidance("));
const display = html.slice(html.indexOf("    function db("), html.indexOf("    function inspectorTarget(")) +
  html.slice(html.indexOf("    const channelRows ="), html.indexOf("    function streamTarget()"));
const monitoring = html.slice(html.indexOf("    async function refreshMonitoring()"), html.indexOf("    async function refreshAudioHistory()"));
const audio = html.slice(html.indexOf("    async function refreshAudioState()"), html.indexOf('    dashboardElement("asio-refresh")'));
assert.ok(display.includes("async function refreshLiveAnalysis()") && audio.includes("updateConsoleOnlyMeasurement()"));

function node() {
  let text = "";
  return {
    children: [], style: {}, dataset: {}, value: "", hidden: false,
    classList: { toggle() {} },
    get textContent() { return text; },
    set textContent(value) { text = value; this.children = []; },
    replaceChildren(...items) { this.children = items; text = ""; },
    append(...items) { this.children.push(...items); },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(event, fn) { this[event] = fn; }
  };
}

function setup() {
  const elements = {};
  const element = id => elements[id] ||= node();
  const now = Date.now();
  const ip = "10.0.0.2";
  let monitored = false, hasName = true, finishDemo;
  const calls = [];
  const fetch = url => {
    calls.push(url);
    if (url === "/api/audio/state") return Promise.resolve({ ok: true, json: async () => ({ active: false, lastError: null, measurements: [] }) });
    if (url === "/api/console/monitor") return Promise.resolve({ ok: true, json: async () => monitored
      ? { active: true, ipAddress: ip, channels: [23], startedAt: new Date(now - 10000).toISOString(),
          lastSuccess: new Date().toISOString(), lastError: null }
      : { active: false, channels: [], lastError: null } });
    if (url === "/api/console/history") return Promise.resolve({ ok: true, json: async () => ({
      observations: monitored && hasName ? [{ ipAddress: ip, snapshot: { channel: 23, name: "Synthetic 23",
        nameRetrievedAt: new Date().toISOString() } }] : [], processing: [], changes: [] }) });
    if (url === "/api/demo/advice") return new Promise(resolve => { finishDemo = resolve; });
    throw new Error(`Unexpected request: ${url}`);
  };
  const canvas = node();
  canvas.width = 900; canvas.height = 300;
  const context = vm.createContext({
    fetch, dashboardElement: element, document: { getElementById: element, createElement: node },
    channelContainer: element("channels"), selectedTitle: element("selected-title"), spectrum: canvas,
    ctx: { clearRect() {}, fillText() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} },
    renderHistory() {}, appendAdviceDetails() {}, adviceChecklist: { items: new Map(), observe() {} }, renderAdvice() {},
    channelAdviceSummary: () => ({critical:0,high:0,medium:0,low:0,feedback:false,clipping:false}), setAdviceScope() {},
    demoCurrent: () => false, clearDemoAdvice() {}, startDemoAdvice() {}
  });
  vm.runInContext(`let audioState = {active: false, lastError: null, measurements: []},
    audioStateRevision = 0, audioStateReadFailed = false, audioCommandPending = false, audioActionError = "", wasAudioActive = false,
    consoleMonitor = null, consoleObservations = [], consoleHistoryAvailable = true, consoleProcessing = [],
    lastConsoleProbe = null, lastConsoleProbeFailure = null, wingIpEdited = false, monitorActionError = "", historicalChanges = [],
    mappings = { deviceName: "", mappings: [] }, selectedChannel = { number: 23, name: "Old" }, selectedChannelVisible = false,
    demoChannels = [{ number: 1, name: "Demo", phase: 0 }], tick = 0, liveSpectrum = null,
    analysisRevision = 0, monitoringRevision = 0, demoRequestInFlight = false, comparisonRevision = 0, streamLoudnessRevision = 0;
    function demoAvailable() { return !!audioState && !audioState.active && !audioState.lastError && !audioStateReadFailed &&
      consoleHistoryAvailable && !consoleMonitor?.lastError && !consoleOnlyChannels().length; }`
    + helpers + display + monitoring + audio, context);
  return { context, elements, element, calls, setMonitored: value => { monitored = value; },
    setHasName: value => { hasName = value; },
    finishDemo: () => finishDemo({ ok: true, json: async () => ({ advice: [{ severity: "HIGH", input: 1, message: "Synthetic demo" }] }) }) };
}

test("repeated monitoring and audio polls keep a selected WING channel free of demo data", async () => {
  const t = setup();
  t.setMonitored(true);
  await t.context.refreshMonitoring();
  for (let i = 0; i < 3; i++) {
    await t.context.refreshAudioState();
    t.context.updateDemo();
    await t.context.refreshLiveAnalysis();
    assert.equal(vm.runInContext("selectedChannel.number", t.context), 23);
    assert.match(t.element("selected-title").textContent, /WING 23 · Synthetic 23/);
    assert.equal(t.element("view-source").textContent, "WING names only");
    assert.equal(t.element("signal-status").textContent, "CAPTURE OFF");
    assert.equal(t.element("peak").textContent, "—");
    assert.equal(t.element("rms").textContent, "—");
    assert.match(t.element("spectrum-label").textContent, /capture off/);
    assert.match(t.element("advice-status").textContent, /no audio advice/);
  }
  assert.equal(t.calls.filter(url => url === "/api/demo/advice").length, 0);
  t.setMonitored(false);
  await t.context.refreshMonitoring();
  await t.context.refreshAudioState();
  t.context.updateDemo();
  assert.equal(t.element("view-source").textContent, "Simulated");
  assert.equal(vm.runInContext("selectedChannel.number", t.context), 1);
});

test("monitoring with no fresh names never falls back to simulated audio", async () => {
  const t = setup();
  t.setMonitored(true);
  t.setHasName(false);
  await t.context.refreshMonitoring();
  await t.context.refreshAudioState();
  t.context.updateDemo();
  await t.context.refreshLiveAnalysis();
  assert.match(t.element("selected-title").textContent, /WING 23 · WING channel 23/);
  assert.equal(t.element("signal-status").textContent, "CAPTURE OFF");
  assert.equal(t.element("peak").textContent, "—");
  assert.ok(!t.calls.includes("/api/demo/advice"));
});

test("a late demo response cannot appear after console-only mode starts", async () => {
  const t = setup();
  const pending = t.context.refreshLiveAnalysis();
  t.setMonitored(true);
  await t.context.refreshMonitoring();
  await t.context.refreshAudioState();
  t.finishDemo();
  await pending;
  assert.match(t.element("advice-status").textContent, /no audio advice/);
  assert.equal(t.element("advice-demo").children.length, 0);
});
