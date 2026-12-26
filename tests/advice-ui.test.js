const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const code = html.slice(html.indexOf("    class AdviceChecklist {"), html.indexOf("    async function refreshSnapshot()"));
const reviewSaveCode = html.slice(html.indexOf("    async function saveTrackedReview("), html.indexOf("    async function reviewAdvice("));
assert.ok(code.includes("function renderAdvice(") && code.includes("advice-history-toggle"));
const base = Date.parse("2026-01-01T00:00:00Z");
const iso = second => new Date(base + second * 1000).toISOString();

function node() {
  let text = "";
  const result = {
    children: [], dataset: {}, style: {}, value: "", hidden: false, disabled: false, parentNode: null,
    get textContent() { return text + this.children.map(child => typeof child === "object" ? child.textContent : child).join(""); },
    set textContent(value) { text = value; this.children.forEach(child => { if (typeof child === "object") child.parentNode = null; }); this.children = []; },
    append(...items) { for (const item of items) this.insertBefore(item, null); },
    replaceChildren(...items) { this.textContent = ""; this.append(...items); },
    insertBefore(item, before) {
      if (item.parentNode) item.remove();
      const position = before ? this.children.indexOf(before) : -1;
      this.children.splice(position < 0 ? this.children.length : position, 0, item);
      item.parentNode = this;
    },
    remove() {
      if (!this.parentNode) return;
      const index = this.parentNode.children.indexOf(this);
      if (index >= 0) this.parentNode.children.splice(index, 1);
      this.parentNode = null;
    },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(event, handler) { this[event] = () => handler({ currentTarget: this }); }
  };
  return result;
}

function setup(storage = new Map()) {
  let now = base;
  class Clock extends Date { static now() { return now; } }
  const elements = {};
  const element = id => elements[id] ||= node();
  element("advice-mode").value = "15000";
  element("tracked-advice-panel").hidden = true;
  const context = vm.createContext({
    Date: Clock, dashboardElement: element, document: { getElementById: element, createElement: node, createElementNS: node },
    mappingCovers: () => false, freshWingName: () => null, freshAudio: () => true,
    instrumentGuidance: () => "", refreshAdviceHistory: async () => {},
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    fetch: async () => { throw new Error("Unexpected request"); }, consoleOnlyChannels: () => []
  });
  vm.runInContext(`let audioState = null, mappings = {mappings: []}, consoleMonitor = null,
    consoleHistoryAvailable = false, audioStateReadFailed = false, audioActionError = "", monitorActionError = "",
    audioStateCheckedAt = Date.now(), monitorStateCheckedAt = Date.now(), audioCommandPending = false, monitorCommandPending = false,
    demoChannels = Array.from({length: 16}, (_, i) => ({name: "Demo " + (i + 1)})),
    consoleObservations = [], consoleProcessing = [], importedSnapshot = null, trackedAdvice = [], adviceHistoryReviewVersion = 0;` + code + "\nadviceHistoryLoaded = true;", context);
  function push(second, entries, force = false) {
    now = base + second * 1000;
    context.testState = { active: true, captureId: "capture", continuityEpoch: 0, updatedAt: iso(second),
      adviceEvaluatedAt: iso(second), spectrumEvaluatedAt: iso(second), advice: entries };
    vm.runInContext(`audioState = testState; adviceChecklist.observe(audioState, Date.now()); renderAdvice(${force});`, context);
  }
  return { context, element, push };
}
function advice(kind, input, second, severity = "INFO", extra = {}) {
  return { kind, input, severity, observedAt: iso(second), message: "Synthetic only",
    source: kind === "PEAK" ? "ASIO input samples" : "ASIO input FFT",
    evidence: kind === "PEAK" ? "Peak -2 dBFS" : "Synthetic evidence", suggestedAction: "Inspect this input.", ...extra };
}

test("demo uses independent examples and page-only review actions", async () => {
  const t = setup();
  vm.runInContext(`audioState = {active:false, lastError:null}; consoleMonitor = {active:false, lastError:null}; consoleHistoryAvailable = true;
    startDemoAdvice({advice:[{kind:"PEAK",input:2,severity:"HIGH",evidence:"Peak 0 dBFS; 2 samples near full scale.",
      message:"Provider example",suggestedAction:"Check the input.",source:"SIMULATED"}]}); renderAdvice(true);`, t.context);
  assert.equal(t.context.channelAdviceSummary(1).feedback, true);
  assert.equal(t.context.channelAdviceSummary(2).clipping, true);
  assert.equal(t.context.channelAdviceSummary(3).high, 1);
  assert.equal(t.context.channelAdviceSummary(4).medium, 1);
  assert.equal(t.context.channelAdviceSummary(5).low, 1);
  t.context.setAdviceScope(2, "all", "clipping");
  assert.equal(t.element("advice-critical").children.length, 1);
  const demo = vm.runInContext(`Array.from(adviceChecklist.items.values()).find(item => item.advice.input === 2)`, t.context);
  await t.context.reviewAdvice(demo, "MONITORING");
  assert.equal(demo.status, "MONITORING");
  assert.equal(demo.pinned, true);
  assert.match(demo.reviewMessage, /Demo only.*not saved/i);
  vm.runInContext(`audioState = {active:true, captureId:"new-live"}; renderAdvice(true);`, t.context);
  assert.equal(t.element("advice-critical").children.length, 0);
  assert.equal(vm.runInContext("adviceChecklist.items.size", t.context), 0);
  await t.context.reviewAdvice(demo, "ACKNOWLEDGED");
  assert.match(t.element("advice-action-message").textContent, /no longer available/);
});

test("demo requires recent, confirmed stopped states even when errors are retained", () => {
  const t = setup();
  vm.runInContext(`audioState = {active:false, lastError:"Synthetic capture error"};
    consoleMonitor = {active:false, lastError:"Synthetic monitor error"}; consoleHistoryAvailable = true;`, t.context);
  assert.equal(t.context.demoAvailable(), true);
  for (const [invalid, restore] of [
    ["audioState.active = true", "audioState.active = false"],
    ["audioState.active = undefined", "audioState.active = false"],
    ["consoleMonitor.active = true", "consoleMonitor.active = false"],
    ["consoleMonitor.active = undefined", "consoleMonitor.active = false"],
    ["audioStateReadFailed = true", "audioStateReadFailed = false"],
    ["consoleHistoryAvailable = false", "consoleHistoryAvailable = true"],
    ["audioCommandPending = true", "audioCommandPending = false"],
    ["monitorCommandPending = true", "monitorCommandPending = false"],
    ["audioStateCheckedAt = Date.now() - 2001", "audioStateCheckedAt = Date.now()"],
    ["monitorStateCheckedAt = Date.now() - 12001", "monitorStateCheckedAt = Date.now()"]
  ]) {
    vm.runInContext(invalid, t.context);
    assert.equal(t.context.demoAvailable(), false, invalid);
    vm.runInContext(restore, t.context);
  }
});

test("channel signals require actual near-full-scale samples and growing feedback, then clear or go unavailable", () => {
  const t = setup();
  const clip = second => advice("PEAK", 1, second, "HIGH", { evidence: "Peak -0.0 dBFS; 12 samples near full scale." });
  const feedback = second => advice("POSSIBLE_FEEDBACK_GROWTH", 1, second, "WARNING");
  t.push(0, [advice("PEAK", 1, 0, "HIGH", { evidence: "Peak -3 dBFS; configured critical threshold exceeded." }),
    advice("SUSTAINED_TONE", 1, 0)]);
  assert.equal(t.context.channelAdviceSummary(1).clipping, false);
  assert.equal(t.context.channelAdviceSummary(1).feedback, false);
  t.push(1, [clip(1), feedback(1), advice("SUSTAINED_TONE", 1, 1)]);
  assert.equal(t.context.channelAdviceSummary(1).critical, 2);
  assert.equal(t.context.channelAdviceSummary(1).clipping, true);
  assert.equal(t.context.channelAdviceSummary(1).feedback, true);
  t.push(2, [advice("PEAK", 1, 2, "HIGH", { evidence: "Peak -3 dBFS; configured critical threshold exceeded." })]);
  assert.equal(t.context.channelAdviceSummary(1).clipping, true);
  assert.equal(t.context.channelAdviceSummary(1).feedback, true);
  t.push(3, [advice("PEAK", 1, 3, "HIGH")]);
  t.push(4, [advice("PEAK", 1, 4, "HIGH")]);
  assert.equal(t.context.channelAdviceSummary(1).clipping, false);
  assert.equal(t.context.channelAdviceSummary(1).feedback, false);
  t.push(5, [clip(5), feedback(5)]);
  vm.runInContext("audioState.continuityEpoch = 1; audioState.continuityPending = true; adviceChecklist.observe(audioState, Date.now())", t.context);
  assert.equal(t.context.channelAdviceSummary(1).clipping, false);
  assert.equal(t.context.channelAdviceSummary(1).feedback, false);
});

test("exclusive channel and signal filters do not leak other urgent cards, even when paused", () => {
  const t = setup();
  t.push(0, [
    advice("PEAK", 1, 0, "HIGH", { evidence: "Peak 0 dBFS; 2 samples near full scale." }),
    advice("POSSIBLE_FEEDBACK_GROWTH", 1, 0, "WARNING"),
    advice("PEAK", 2, 0, "HIGH")
  ]);
  t.element("advice-pause").click();
  t.context.setAdviceScope(1, "critical");
  assert.equal(t.element("advice-critical").children.length, 2);
  t.context.setAdviceScope(1, "all", "feedback");
  assert.equal(t.element("advice-critical").children.length, 1);
  assert.match(t.element("advice-critical").children[0].children[0].textContent, /feedback/i);
  t.context.setAdviceScope(1, "all", "clipping");
  assert.equal(t.element("advice-critical").children.length, 1);
  assert.match(t.element("advice-critical").children[0].children[0].textContent, /peak|clipping/i);
  t.context.setAdviceScope();
  assert.equal(t.element("advice-critical").children.length, 3);
});

test("severity counts are distinct per input, include both overlap inputs, and cover all 48 inputs", () => {
  const t = setup();
  for (let second = 0; second <= 30; second++) {
    const overlap = advice("SPECTRAL_OVERLAP", 1, second, "INFO", { relatedInput: 2 });
    t.push(second, [advice("PEAK", 1, second, "WARNING"),
      advice("SUSTAINED_TONE", 1, second), overlap, overlap,
      advice("PEAK", 48, second, "HIGH")], second === 30);
  }
  const one = t.context.channelAdviceSummary(1);
  assert.equal(one.high, 1);
  assert.equal(one.medium, 1);
  assert.equal(one.low, 1);
  assert.equal(t.context.channelAdviceSummary(2).low, 1);
  assert.equal(t.context.channelAdviceSummary(48).critical, 1);
  t.context.setAdviceScope(2, "low");
  assert.equal(t.element("advice-normal").children.length, 1);
  assert.match(t.element("advice-normal").children[0].children[0].textContent, /1.*2/);
});

test("critical cards bypass pause and cadence, never cap, and retain their open details", () => {
  const t = setup();
  t.element("advice-mode").value = "60000";
  t.element("advice-pause").click();
  t.push(0, Array.from({ length: 48 }, (_, index) => advice("PEAK", index + 1, 0, "HIGH")));
  const list = t.element("advice-critical");
  assert.equal(list.children.length, 48);
  const card = list.children[0], detail = card.children[3];
  detail.open = true;
  t.push(1, Array.from({ length: 48 }, (_, index) => advice("PEAK", index + 1, 1, "HIGH")));
  assert.equal(list.children[0], card);
  assert.equal(list.children[0].children[3].open, true);
  t.push(2, []);
  assert.equal(list.children.length, 48);
  assert.match(list.children[0].children[2].textContent, /checking for clear/);
  t.push(3, []);
  assert.equal(list.children.length, 48);
  t.push(4, []);
  assert.equal(list.children.length, 0);
  assert.equal(t.element("advice-announcement").textContent, "");
});

test("noncritical pages show at most three and controls keep items available", async () => {
  const t = setup();
  for (let second = 0; second <= 5; second++)
    t.push(second, Array.from({ length: 5 }, (_, i) => advice("PEAK", i + 1, second, "WARNING")), second === 5);
  const normal = t.element("advice-normal");
  assert.equal(normal.children.length, 3);
  assert.equal(t.element("advice-pages").hidden, false);
  const first = normal.children[0];
  first.children[6].click();
  assert.equal(normal.children[0], first);
  assert.equal(first.children[6].textContent, "Unpin");
  t.element("advice-next").click();
  assert.equal(normal.children.length, 2);
  t.element("advice-previous").click();
  assert.equal(normal.children[0], first);
  t.element("advice-history-toggle").click();
  assert.equal(t.element("tracked-advice-panel").hidden, false);
  assert.equal(t.element("advice-history-toggle")["aria-expanded"], "true");
  await first.children[4].click();
  assert.match(t.element("advice-action-message").textContent, /this page only/);
  assert.match(first.children[2].textContent, /Acknowledged/);
});

test("feedback missing from old history can be acknowledged and still stays visible", async () => {
  const t = setup();
  t.push(0, [advice("POSSIBLE_FEEDBACK_GROWTH", 6, 0, "WARNING")]);
  const row = t.element("advice-critical").children[0];
  await row.children[4].click();
  assert.match(t.element("advice-action-message").textContent, /older bridge/);
  t.push(1, [advice("POSSIBLE_FEEDBACK_GROWTH", 6, 1, "WARNING")]);
  assert.equal(t.element("advice-critical").children[0], row);
  assert.match(row.children[2].textContent, /Acknowledged/);
});

test("names appear only with a fresh explicit mapping", () => {
  const t = setup();
  t.context.freshWingName = channel => channel === 2 ? "Synthetic mapped name" : null;
  const a = advice("PEAK", 1, 0, "HIGH");
  t.push(0, [a]);
  assert.doesNotMatch(t.element("advice-critical").children[0].children[0].textContent, /Synthetic mapped name/);
  vm.runInContext(`mappings = {mappings: [{ input: 1, consoleChannel: 2, role: "Channel" }]};`, t.context);
  t.context.mappingCovers = () => true;
  t.push(1, [advice("PEAK", 1, 1, "HIGH")]);
  assert.match(t.element("advice-critical").children[0].children[0].textContent, /Synthetic mapped name/);
  t.context.freshWingName = () => null;
  t.push(2, [advice("PEAK", 1, 2, "HIGH")]);
  assert.doesNotMatch(t.element("advice-critical").children[0].children[0].textContent, /Synthetic mapped name/);
});

test("a pinned alert remains available as historical after a new capture", () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  const row = t.element("advice-critical").children[0];
  row.children[6].click();
  t.context.newState = { active: true, captureId: "new-capture", continuityEpoch: 0, updatedAt: iso(1),
    adviceEvaluatedAt: iso(1), spectrumEvaluatedAt: iso(1), advice: [] };
  vm.runInContext("audioState = newState; adviceChecklist.observe(audioState, Date.parse(newState.updatedAt)); renderAdvice(true);", t.context);
  assert.equal(t.element("advice-critical").children.length, 0);
  assert.equal(t.element("advice-normal").children[0], row);
  assert.match(row.children[2].textContent, /Not current/);
});

test("a worsening while acknowledgement is being saved remains a new urgent alert", async () => {
  const t = setup();
  let release;
  t.context.fetch = () => new Promise(resolve => { release = resolve; });
  t.push(0, [advice("PEAK", 1, 0, "HIGH", { evidence: "Peak -3 dBFS" })]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id: "synthetic", captureId: "capture", group: "LEVEL", kind: "PEAK",
    input: 1, relatedInput: null, status: "NEW", severity: "HIGH", version: 1, lastSeenAt: "${iso(0)}"}];`, t.context);
  const row = t.element("advice-critical").children[0];
  const pending = row.children[4].click();
  t.push(1, [advice("PEAK", 1, 1, "HIGH", { evidence: "Peak -1 dBFS" })]);
  release({ ok: true, json: async () => ({ status: "ACKNOWLEDGED", kind:"PEAK", severity: "HIGH", evidence:"Peak -3 dBFS", version: 2 }) });
  await pending;
  assert.match(t.element("advice-action-message").textContent, /worsening/);
  assert.match(row.children[2].textContent, /New/);
});

test("calm presentation is paced and pause freezes normal changes", () => {
  const t = setup();
  for (let second = 0; second <= 5; second++)
    t.push(second, [advice("PEAK", 1, second, "WARNING", { evidence: `Peak ${-10 + second} dBFS` })]);
  assert.equal(t.element("advice-normal").children.length, 0);
  for (let second = 6; second <= 15; second++)
    t.push(second, [advice("PEAK", 1, second, "WARNING", { evidence: `Peak ${-10 + second} dBFS` })]);
  const row = t.element("advice-normal").children[0];
  assert.ok(row);
  const before = row.children[2].textContent;
  t.element("advice-pause").click();
  for (let second = 16; second <= 35; second++)
    t.push(second, [advice("PEAK", 1, second, "WARNING", { evidence: `Peak ${-10 + second} dBFS` })]);
  assert.equal(t.element("advice-normal").children[0], row);
  assert.equal(row.children[2].textContent, before);
  t.element("advice-pause").click();
  assert.notEqual(row.children[2].textContent, before);
});

test("history controls remain stable across refreshes and save user choices", async () => {
  const historyCode = html.slice(html.indexOf("    const trackedAdviceCards = new Map()"),
    html.indexOf("    async function refreshChangeComparisons()"));
  const elements = {};
  const element = id => elements[id] ||= node();
  const entry = { id: "synthetic", captureId: "capture", firstSeenAt: iso(0), lastSeenAt: iso(1),
    input: 1, kind: "PEAK", status: "NEW", severity: "HIGH", version: 1, message: "Synthetic only" };
  const calls = [];
  const context = vm.createContext({
    dashboardElement: element, document: { getElementById: element, createElement: node },
    freshAudio: () => true, renderHistory() {}, renderAdvice() {}, adviceChecklist: { items: new Map() },
    trackedMatch: () => null, Date,
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (options?.method === "POST") { entry.status = JSON.parse(options.body).status; entry.version++; return { ok: true, json: async () => ({ ...entry }) }; }
      return { ok: true, json: async () => ({ entries: [entry], reviewVersion: 2, status: { lastError: null } }) };
    }
  });
  vm.runInContext(`let audioState = {captureId:"capture"}, trackedAdvice = [], adviceHistoryReviewVersion = 0, adviceHistoryLoaded = false;` + reviewSaveCode + historyCode, context);
  await context.refreshAdviceHistory();
  const row = element("tracked-advice").children[0], acknowledge = row.children[1];
  await context.refreshAdviceHistory();
  assert.equal(element("tracked-advice").children[0], row);
  assert.equal(row.children[1], acknowledge);
  await acknowledge.click();
  assert.equal(entry.status, "ACKNOWLEDGED");
  assert.equal(row.children[1].disabled, true);
  assert.equal(calls.filter(call => call.options?.method === "POST").length, 1);
});

test("check-soon recommendations come before earlier improvement patterns", () => {
  const t = setup();
  for (let second = 0; second <= 35; second++) {
    const observations = [advice("LOW_FREQUENCY", 1, second)];
    if (second >= 30) observations.push(advice("PEAK", 2, second, "WARNING"));
    t.push(second, observations, second === 35);
  }
  const items = t.element("advice-normal").children;
  assert.match(items[0].children[0].textContent, /^02 · ASIO input — Check soon · High signal level; clipping not confirmed/);
  assert.match(items[1].children[0].textContent, /^01 · ASIO input — Improvement · Strong low-frequency energy/);
});

for (const pace of [15000, 60000]) test(`cleared warning gets a full first-display hold at ${pace / 1000}s pace`, () => {
  const t = setup();
  t.element("advice-mode").value = String(pace);
  for (let second = 0; second <= pace / 1000 + 30; second++) {
    t.push(second, second <= 6 ? [advice("PEAK", 1, second, "WARNING")] : [], second === pace / 1000 + 30);
    const rows = t.element("advice-normal").children;
    if (second < pace / 1000) assert.equal(rows.length, 0);
    if (second === pace / 1000) {
      assert.equal(rows.length, 1);
      assert.match(rows[0].children[2].textContent, /No longer observed/);
    }
    if (second === pace / 1000 + 29) assert.equal(rows.length, 1);
  }
  assert.equal(t.element("advice-normal").children.length, 0);
});

test("pinned improvement stays on first page as warnings arrive", () => {
  const t = setup();
  for (let second = 0; second <= 30; second++)
    t.push(second, [advice("LOW_FREQUENCY", 1, second)], second === 30);
  const row = t.element("advice-normal").children[0];
  row.children[6].click();
  for (let second = 31; second <= 36; second++)
    t.push(second, [advice("LOW_FREQUENCY", 1, second), ...[2, 3, 4].map(i => advice("PEAK", i, second, "WARNING"))], second === 36);
  assert.equal(t.element("advice-normal").children.length, 3);
  assert.equal(t.element("advice-normal").children[0], row);
  t.element("advice-next").click();
  assert.equal(t.element("advice-normal").children.length, 1);
  assert.match(t.element("advice-normal").children[0].children[0].textContent, /^04 · ASIO input/);
});

test("paused control actions do not refresh routine observations or add new items", async () => {
  const t = setup();
  for (let second = 0; second <= 5; second++) t.push(second, [advice("PEAK", 1, second, "WARNING")], second === 5);
  const row = t.element("advice-normal").children[0], before = row.children[2].textContent;
  t.element("advice-pause").click();
  for (let second = 6; second <= 12; second++)
    t.push(second, [advice("PEAK", 1, second, "WARNING", { evidence: "Peak -1 dBFS" }), advice("PEAK", 2, second, "WARNING")]);
  row.children[6].click();
  assert.equal(row.children[2].textContent, `Pinned · ${before}`);
  assert.equal(t.element("advice-normal").children.length, 1);
  await row.children[4].click();
  assert.match(row.children[2].textContent, /Acknowledged/);
  assert.match(row.children[2].textContent, /6 distinct detections/);
  t.element("advice-mode").value = "60000";
  t.element("advice-mode").change();
  assert.equal(t.element("advice-normal").children.length, 1);
  assert.match(row.children[2].textContent, /6 distinct detections/);
  t.element("advice-pause").click();
  assert.equal(t.element("advice-normal").children.length, 2);
});

test("issue titles and mapped mix roles include sources and caution", () => {
  const t = setup();
  t.context.mappingCovers = () => true;
  t.context.freshWingName = channel => channel === 2 ? "Synthetic mapped name" : null;
  vm.runInContext(`mappings = {mappings: [{ input: 1, role: "FOH Left", consoleChannel: 2 },
    { input: 2, role: "Stream Right" }]};`, t.context);
  t.push(0, [advice("SPECTRAL_OVERLAP", 1, 0, "HIGH", { relatedInput: 2, evidence: "Synthetic frequency overlap." })]);
  const row = t.element("advice-critical").children[0];
  assert.match(row.children[0].textContent, /Frequency overlap; masking not confirmed/);
  assert.match(row.children[0].textContent, /^01 · FOH Left \(assigned\) and 02 · Stream Right \(assigned\) —/);
  assert.doesNotMatch(row.children[0].textContent, /Synthetic mapped name/);
  assert.match(row.children[1].textContent, /Evidence: Synthetic frequency overlap/);
  t.context.mappingCovers = () => false;
  t.push(1, [advice("SPECTRAL_OVERLAP", 1, 1, "HIGH", { relatedInput: 2 })]);
  assert.doesNotMatch(row.children[0].textContent, /FOH Left|Stream Right|Synthetic mapped name/);
});

test("issue icons follow the displayed observation and keep evidence and action separate", () => {
  const t = setup();
  const samples = [
    advice("PEAK", 1, 0, "HIGH", { evidence: "Peak -2 dBFS" }),
    advice("PEAK", 2, 0, "HIGH", { evidence: "Peak 0 dBFS; 2 samples near full scale." }),
    advice("LOW_CREST", 3, 0, "HIGH"), advice("LOW_FREQUENCY", 4, 0, "HIGH"),
    advice("SUSTAINED_TONE", 5, 0, "HIGH"), advice("POSSIBLE_FEEDBACK_GROWTH", 6, 0, "HIGH"),
    advice("SPECTRAL_OVERLAP", 7, 0, "HIGH", { relatedInput: 8 })
  ];
  t.push(0, samples);
  const rows = t.element("advice-critical").children;
  assert.deepEqual(rows.map(row => row.children[0].children[0].dataset.issueIcon).sort(),
    ["clipping", "dense", "feedback", "low", "overlap", "peak", "tone"]);
  const peak = rows.find(row => row.children[0].children[0].dataset.issueIcon === "peak");
  assert.match(peak.children[1].children[0].textContent, /^Evidence:/);
  assert.match(peak.children[1].children[1].textContent, /^Action:/);
  t.push(1, samples.map(item => ({ ...item, observedAt: iso(1) })));
  assert.equal(peak.children[0].children.filter(child => child.className === "advice-icon").length, 1);
  assert.equal(peak.children[0].children[0].children.length, 1);
  t.push(2, samples.map(item => ({ ...item, observedAt: iso(2), ...(item.input === 1 ? { evidence: "" } : {}) })));
  assert.equal(peak.children[1].children[0].hidden, true);
  assert.match(peak.children[1].children[1].textContent, /^Action:/);
});

test("headers lead with input numbers and only fresh explicitly mapped channel names", () => {
  const t = setup();
  t.context.mappingCovers = () => true;
  t.context.freshWingName = channel => channel === 9 ? "Synthetic Vocal" : "Unverified same-number name";
  vm.runInContext(`mappings = {mappings: [{ input: 1, role: "Channel", consoleChannel: 9 },
    { input: 3, role: "FOH Left" }]};`, t.context);
  t.push(0, [advice("PEAK", 1, 0, "HIGH"), advice("PEAK", 2, 0, "HIGH"), advice("PEAK", 3, 0, "HIGH")]);
  const titles = t.element("advice-critical").children.map(row => row.children[0].textContent);
  assert.ok(titles.some(title => /^01 · Synthetic Vocal \(mapped\) —/.test(title)));
  assert.ok(titles.some(title => /^02 · ASIO input —/.test(title)));
  assert.ok(titles.some(title => /^03 · FOH Left \(assigned\) —/.test(title)));
  assert.ok(titles.every(title => !title.includes("Unverified same-number name")));
  t.context.mappingCovers = () => false;
  t.push(1, [advice("PEAK", 1, 1, "HIGH"), advice("PEAK", 2, 1, "HIGH"), advice("PEAK", 3, 1, "HIGH")]);
  assert.ok(t.element("advice-critical").children.every(row => /· ASIO input —/.test(row.children[0].textContent)));
});

test("the icon follows the evidence actually shown when clipping is held or filtered", () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH", { evidence: "Peak 0 dBFS; 2 samples near full scale." })]);
  t.push(1, [advice("PEAK", 1, 1, "HIGH", { evidence: "Peak -3 dBFS" })]);
  const card = t.element("advice-critical").children[0];
  assert.equal(card.children[0].children[0].dataset.issueIcon, "peak");
  assert.match(card.children[1].textContent, /Peak -3 dBFS/);
  t.context.setAdviceScope(1, "all", "clipping");
  assert.equal(card.children[0].children[0].dataset.issueIcon, "clipping");
  assert.match(card.children[1].textContent, /samples near full scale/);
  t.element("advice-pause").click();
  t.context.setAdviceScope();
  assert.equal(card.children[0].children[0].dataset.issueIcon, "peak");
  assert.equal(card.children[0].children.filter(child => child.className === "advice-icon").length, 1);
});

test("pace persists independently while pause always starts off", () => {
  const saved = new Map(), first = setup(saved);
  first.element("advice-mode").value = "60000";
  first.element("advice-mode").change();
  first.element("advice-pause").click();
  const second = setup(saved);
  assert.equal(second.element("advice-mode").value, "60000");
  assert.equal(vm.runInContext("advicePaused", second.context), false);
  assert.deepEqual([...saved.keys()], ["wing-advisor-advice-pace"]);
});

test("urgent clears after three clean windows, including lower-severity observations", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  const row = t.element("advice-critical").children[0];
  await row.children[4].click();
  t.element("advice-pause").click();
  t.push(1, [advice("PEAK", 1, 1, "WARNING")]);
  assert.equal(t.element("advice-critical").children[0], row);
  assert.match(row.children[2].textContent, /checking for clear/);
  t.push(2, [advice("PEAK", 1, 2, "HIGH")]);
  assert.match(row.children[2].textContent, /Acknowledged/);
  assert.equal(vm.runInContext("[...adviceChecklist.items.values()][0].alertVersion", t.context), 1);
  for (let second = 3; second <= 5; second++) t.push(second, [advice("PEAK", 1, second, "WARNING")]);
  assert.equal(t.element("advice-critical").children.length, 0);
  t.push(6, [advice("PEAK", 1, 6, "HIGH")]);
  assert.match(t.element("advice-critical").children[0].children[2].textContent, /New/);
  assert.equal(vm.runInContext("[...adviceChecklist.items.values()][0].alertVersion", t.context), 2);
});

test("history pagination stays stable and older bridges remain read-only", async () => {
  const historyCode = html.slice(html.indexOf("    const trackedAdviceCards = new Map()"), html.indexOf("    async function refreshChangeComparisons()"));
  const elements = {}, element = id => elements[id] ||= node();
  element("tracked-advice-panel").hidden = false;
  const entries = Array.from({ length: 48 }, (_, index) => ({ id: String(index), captureId: "capture",
    firstSeenAt: iso(index), lastSeenAt: iso(index), input: index + 1, kind: "PEAK", status: "NEW",
    severity: "HIGH", version: 1, message: "Synthetic only" }));
  let version = 2, writes = 0;
  const context = vm.createContext({ dashboardElement: element, document: { getElementById: element, createElement: node },
    freshAudio: () => true, renderHistory() {}, renderAdvice() {}, adviceChecklist: { items: new Map() }, trackedMatch: () => null, Date,
    fetch: async (url, options) => {
      if (options?.method === "POST") { writes++; return { ok: true, json: async () => ({}) }; }
      return { ok: true, json: async () => ({ entries, reviewVersion: version, status: { lastError: null } }) };
    } });
  vm.runInContext(`let audioState = {captureId:"capture"}, trackedAdvice = [], adviceHistoryReviewVersion = 0, adviceHistoryLoaded = false;` + reviewSaveCode + historyCode, context);
  await context.refreshAdviceHistory();
  assert.equal(element("tracked-advice").children.length, 20);
  element("tracked-advice-next").click();
  const row = element("tracked-advice").children[0];
  entries[0].firstSeenAt = iso(100);
  await context.refreshAdviceHistory();
  assert.equal(element("tracked-advice").children[0], row);
  element("tracked-advice-next").click();
  assert.equal(element("tracked-advice").children.length, 8);
  version = undefined;
  await context.refreshAdviceHistory();
  assert.match(element("tracked-advice-status").textContent, /read-only/);
  assert.equal(element("tracked-advice").children[0].children[1].disabled, true);
  assert.equal(writes, 0);
});

test("tracked acknowledgement and later worsening synchronize to the checklist", () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH", { evidence: "Peak -3 dBFS" })]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture",
    group:"LEVEL",kind:"PEAK",input:1,status:"ACKNOWLEDGED",severity:"HIGH",acknowledgedSeverity:"HIGH",
    acknowledgedMetric:-3,version:2,lastSeenAt:"${iso(0)}"}]; renderAdvice();`, t.context);
  const row = t.element("advice-critical").children[0];
  assert.match(row.children[2].textContent, /Acknowledged/);
  t.push(1, [advice("PEAK", 1, 1, "HIGH", { evidence: "Peak -1 dBFS" })]);
  assert.match(row.children[2].textContent, /New/);
  vm.runInContext(`trackedAdvice[0] = {...trackedAdvice[0], status:"NEW", version:3, lastSeenAt:"${iso(1)}"}; renderAdvice();`, t.context);
  assert.match(row.children[2].textContent, /New/);
});

test("a stale or different-severity history observation cannot be acknowledged", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture",
    group:"LEVEL",kind:"PEAK",input:1,status:"NEW",severity:"WARNING",version:1,lastSeenAt:"${iso(0)}"}];`, t.context);
  let writes = 0;
  t.context.fetch = async () => { writes++; throw new Error("Unexpected request"); };
  await t.element("advice-critical").children[0].children[4].click();
  assert.equal(writes, 0);
  assert.match(t.element("advice-action-message").textContent, /latest observation/);
});

test("a conflict during a delayed review never claims a saved acknowledgement", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture",
    group:"LEVEL",kind:"PEAK",input:1,status:"NEW",severity:"HIGH",version:1,lastSeenAt:"${iso(0)}"}];`, t.context);
  let request;
  t.context.fetch = async (url, options) => {
    request = JSON.parse(options.body);
    return { ok: false, json: async () => ({ error: "The observation changed; review its latest state before saving." }) };
  };
  const row = t.element("advice-critical").children[0];
  await row.children[4].click();
  assert.equal(request.expectedVersion, 1);
  assert.match(t.element("advice-action-message").textContent, /Status not saved/);
  assert.match(row.children[2].textContent, /New/);
});

test("feedback escalation remains urgent after acknowledgement during pause", async () => {
  const t = setup();
  t.push(0, [advice("POSSIBLE_FEEDBACK_GROWTH", 1, 0, "WARNING", { evidence: "rose approximately 4 dB" })]);
  const row = t.element("advice-critical").children[0];
  await row.children[4].click();
  t.element("advice-pause").click();
  t.push(1, [advice("POSSIBLE_FEEDBACK_GROWTH", 1, 1, "HIGH", { evidence: "rose approximately 4 dB" })]);
  assert.match(row.children[2].textContent, /New/);
  assert.equal(vm.runInContext("[...adviceChecklist.items.values()][0].alertVersion", t.context), 2);
});

test("pinned urgent advice is visibly marked and remains easy to find after clearing", () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  const row = t.element("advice-critical").children[0];
  row.children[6].click();
  assert.match(row.children[2].textContent, /Pinned/);
  assert.match(t.element("advice-show-pinned").textContent, /1/);
  for (let second = 1; second <= 3; second++) t.push(second, []);
  assert.equal(t.element("advice-normal").children[0], row);
  assert.match(row.children[2].textContent, /No longer observed/);
  t.element("advice-show-pinned").click();
  assert.equal(t.element("advice-normal").children[0], row);
});

test("monitor saves a stable newer reading despite normal history lag and pins it", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture",
    group:"LEVEL",kind:"PEAK",input:1,status:"NEW",severity:"HIGH",evidence:"Peak -2 dBFS",
    version:1,lastSeenAt:"${iso(0)}"}];`, t.context);
  t.push(1, [advice("PEAK", 1, 1, "HIGH")]);
  let written;
  t.context.fetch = async (_url, options) => {
    written = JSON.parse(options.body);
    return { ok:true, json:async () => ({status:"MONITORING", kind:"PEAK", severity:"HIGH", evidence:"Peak -2 dBFS", version:2,
      acknowledgedSeverity:"HIGH", acknowledgedMetric:-2}) };
  };
  const row = t.element("advice-critical").children[0];
  await row.children[5].click();
  assert.equal(written.status, "MONITORING");
  assert.match(row.children[2].textContent, /Monitoring/);
  assert.match(row.children[2].textContent, /Pinned/);
  assert.match(t.element("advice-action-message").textContent, /saved/i);
});

test("monitor shows pending immediately and retries a harmless version conflict", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture", group:"LEVEL",
    kind:"PEAK",input:1,status:"NEW",severity:"HIGH",evidence:"Peak -2 dBFS",version:1,lastSeenAt:"${iso(0)}"}];`, t.context);
  let release, requests = 0;
  t.context.fetch = async (_url, options) => {
    requests++;
    const body = JSON.parse(options.body);
    if (requests === 1) return new Promise(resolve => { release = resolve; });
    assert.equal(body.expectedVersion, 2);
    return { ok:true, json:async () => ({status:"MONITORING",kind:"PEAK",severity:"HIGH",
      evidence:"Peak -2 dBFS",version:3,acknowledgedSeverity:"HIGH",acknowledgedMetric:-2}) };
  };
  t.context.refreshAdviceHistory = async () => {
    vm.runInContext("trackedAdvice[0] = {...trackedAdvice[0], version:2}", t.context);
  };
  const row = t.element("advice-critical").children[0];
  const pending = row.children[5].click();
  assert.match(row.children[7].textContent, /Saving monitoring/);
  assert.equal(row.children[5].disabled, true);
  await row.children[5].click();
  assert.equal(requests, 1);
  release({ ok:false, status:409, json:async () => ({error:"Changed"}) });
  await pending;
  assert.equal(requests, 2);
  assert.match(row.children[2].textContent, /Pinned.*Monitoring/);
  assert.match(row.children[7].textContent, /saved in local history/);
});

test("monitor does not retry when a conflicting observation worsens", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH", { evidence:"Peak -3 dBFS" })]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture", group:"LEVEL",
    kind:"PEAK",input:1,status:"NEW",severity:"HIGH",evidence:"Peak -3 dBFS",version:1,lastSeenAt:"${iso(0)}"}];`, t.context);
  let writes = 0;
  t.context.fetch = async () => { writes++; return { ok:false, status:409, json:async () => ({error:"Changed"}) }; };
  t.context.refreshAdviceHistory = async () => {
    vm.runInContext(`trackedAdvice[0] = {...trackedAdvice[0], version:2, evidence:"Peak -1 dBFS", lastSeenAt:"${iso(1)}"}`, t.context);
  };
  const row = t.element("advice-critical").children[0];
  await row.children[5].click();
  assert.equal(writes, 1);
  assert.match(row.children[7].textContent, /not saved/i);
  assert.doesNotMatch(row.children[2].textContent, /Monitoring|Pinned/);
});

test("a clear and recurrence during a monitor save do not claim the new episode was reviewed", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture", group:"LEVEL",
    kind:"PEAK",input:1,status:"NEW",severity:"HIGH",evidence:"Peak -2 dBFS",version:1,lastSeenAt:"${iso(0)}"}];`, t.context);
  let release;
  t.context.fetch = () => new Promise(resolve => { release = resolve; });
  const row = t.element("advice-critical").children[0];
  const pending = row.children[5].click();
  for (let second = 1; second <= 3; second++) t.push(second, []);
  t.push(4, [advice("PEAK", 1, 4, "HIGH")]);
  release({ ok:true, json:async () => ({status:"MONITORING",kind:"PEAK",severity:"HIGH",
    evidence:"Peak -2 dBFS",version:2,acknowledgedSeverity:"HIGH",acknowledgedMetric:-2}) });
  await pending;
  assert.match(row.children[7].textContent, /earlier reading/);
  assert.match(row.children[2].textContent, /New/);
  assert.doesNotMatch(row.children[2].textContent, /Pinned|Monitoring/);
});

test("saved monitoring survives a slightly delayed history snapshot without hiding a worsening", () => {
  const t = setup();
  for (let second = 0; second <= 5; second++)
    t.push(second, [advice("PEAK", 1, second, "WARNING", { evidence:"Peak -5 dBFS" })], second === 5);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture", group:"LEVEL",
    kind:"PEAK",input:1,status:"MONITORING",severity:"WARNING",evidence:"Peak -5 dBFS",acknowledgedSeverity:"WARNING",
    acknowledgedMetric:-5,version:2,lastSeenAt:"${iso(4)}"}]; renderAdvice(true);`, t.context);
  const row = t.element("advice-normal").children[0];
  assert.match(row.children[2].textContent, /Monitoring/);
  t.push(6, [advice("PEAK", 1, 6, "WARNING", { evidence:"Peak -3 dBFS" })], true);
  assert.match(row.children[2].textContent, /New/);
  assert.match(row.children[7].textContent, /worsened/);
});

test("a stale monitored entry cannot re-review a newly recurring episode", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  const row = t.element("advice-critical").children[0];
  await row.children[5].click();
  for (let second = 1; second <= 3; second++) t.push(second, []);
  t.push(4, [advice("PEAK", 1, 4, "HIGH")]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture", group:"LEVEL",
    kind:"PEAK",input:1,status:"MONITORING",severity:"HIGH",evidence:"Peak -2 dBFS",acknowledgedSeverity:"HIGH",
    acknowledgedMetric:-2,version:4,lastSeenAt:"${iso(2)}"}]; renderAdvice();`, t.context);
  assert.match(row.children[2].textContent, /New/);
  let requests = 0;
  t.context.fetch = async () => { requests++; throw new Error("Unexpected request"); };
  await row.children[5].click();
  assert.equal(requests, 0);
  assert.match(row.children[7].textContent, /not saved/i);
});

test("historical Monitor retries an unchanged conflict and ignores an older history reply", async () => {
  const historyCode = html.slice(html.indexOf("    const trackedAdviceCards = new Map()"), html.indexOf("    async function refreshChangeComparisons()"));
  const elements = {}, element = id => elements[id] ||= node();
  let entry = { id:"historical",captureId:"old",group:"LEVEL",kind:"PEAK",input:1,relatedInput:null,
    status:"NEW",severity:"WARNING",evidence:"Peak -5 dBFS",message:"Synthetic only",
    firstSeenAt:iso(0),lastSeenAt:iso(1),version:1 };
  let writes = 0, returnOld = false;
  const context = vm.createContext({ dashboardElement:element, document:{getElementById:element,createElement:node},
    freshAudio:() => false, renderHistory() {}, renderAdvice() {}, adviceChecklist:{items:new Map()}, trackedMatch:() => null, Date,
    fetch:async (_url, options) => {
      if (options?.method === "POST") {
        writes++;
        if (writes === 1) { entry = {...entry, version:2}; return {ok:false,status:409,json:async()=>({error:"Changed"})}; }
        assert.equal(JSON.parse(options.body).expectedVersion, 2);
        entry = {...entry, status:"MONITORING",version:3};
        return {ok:true,json:async()=>({...entry})};
      }
      const observed = returnOld ? {...entry,status:"NEW",version:2} : {...entry};
      return {ok:true,json:async()=>({entries:[observed],reviewVersion:2,status:{lastError:null}})};
    } });
  vm.runInContext(`let audioState = {captureId:"new"}, trackedAdvice = [], adviceHistoryReviewVersion = 0, adviceHistoryLoaded = false;` +
    reviewSaveCode + historyCode, context);
  await context.refreshAdviceHistory();
  const row = element("tracked-advice").children[0];
  await row.children[2].click();
  assert.equal(writes, 2);
  assert.match(row.children[0].textContent, /MONITORING.*HISTORICAL/);
  assert.match(element("tracked-advice-status").textContent, /saved.*last-seen/);
  returnOld = true;
  await context.refreshAdviceHistory();
  assert.match(row.children[0].textContent, /MONITORING/);
});

test("a lost review response is reported as unconfirmed, not saved", async () => {
  const t = setup();
  t.push(0, [advice("PEAK", 1, 0, "HIGH")]);
  vm.runInContext(`adviceHistoryReviewVersion = 2; trackedAdvice = [{id:"synthetic", captureId:"capture", group:"LEVEL",
    kind:"PEAK",input:1,status:"NEW",severity:"HIGH",evidence:"Peak -2 dBFS",version:1,lastSeenAt:"${iso(0)}"}];`, t.context);
  t.context.fetch = async () => { throw new Error("Connection lost"); };
  const row = t.element("advice-critical").children[0];
  await row.children[5].click();
  assert.match(row.children[7].textContent, /could not be confirmed.*Check history/);
  assert.doesNotMatch(row.children[2].textContent, /Pinned|Monitoring/);
});
