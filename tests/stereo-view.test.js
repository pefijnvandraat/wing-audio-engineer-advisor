const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const start = html.indexOf("    function describeStereo(");
const end = html.indexOf("    function instrumentGuidance(", start);
const code = html.slice(start, end);
assert.ok(code.includes("async function refreshStereoViews"));

function setup(fetch) {
  const now = new Date().toISOString();
  const context = vm.createContext({ fetch, Date, Number, Math, Object,
    freshAudio: () => true, mappingCovers: () => true });
  vm.runInContext(`let stereoViewRevision = 0, stereoViews = {};
    let engineeringView = "foh";
    let audioState = { captureId: "capture", continuityEpoch: 1, deviceName: "synthetic",
      sampleRate: 48000, inputChannels: 4, updatedAt: "${now}" };
    let mappings = { revision: "mapping", mappings: [
      { role: "FOH Left", input: 1 }, { role: "FOH Right", input: 2 },
      { role: "Stream Left", input: 3 }, { role: "Stream Right", input: 4 }
    ] };` + code, context);
  return context;
}

test("mono cancellation, imbalance and silence are described cautiously", () => {
  const c = setup(() => { throw new Error("No fetch expected"); });
  const m = { leftRms: 0.5, rightRms: 0.5, leftPeak: 0.7, rightPeak: 0.7,
    midRms: 0, sideRms: 0.5, correlation: -1 };
  assert.match(c.describeStereo(m).join(" "), /Possible mono cancellation/);
  const mono = { ...m, midRms: 0.5, sideRms: 0, correlation: 1 };
  assert.doesNotMatch(c.describeStereo(mono).join(" "), /Possible mono cancellation/);
  assert.match(c.describeStereo({ ...mono, rightRms: 0, correlation: null }).join(" "), /One side is silent/);
  assert.doesNotMatch(c.describeStereo({ ...mono, leftRms: 0, rightRms: 0, midRms: 0 }).join(" "), /One side is silent|Possible mono cancellation/);
  assert.match(c.describeStereo(null).join(" "), /invalid values/);
});

test("each mapped mix is independently fetched and stale mappings are rejected", async () => {
  let release;
  const c = setup(() => new Promise(resolve => { release = resolve; }));
  const pending = c.refreshStereoViews();
  vm.runInContext('mappings.revision = "changed"', c);
  release({ ok: true, json: async () => ({
    leftInput: 1, rightInput: 2, sampleRate: 48000, capturedAt: new Date().toISOString(), measurement: {}
  }) });
  await pending;
  assert.equal(vm.runInContext("stereoViews.FOH", c), null);
});

test("a failed local read is reported instead of looking like silence", async () => {
  const c = setup(async () => ({ ok: false }));
  await c.refreshStereoViews();
  assert.match(vm.runInContext("stereoViews.FOH.error", c), /unavailable/);
});

test("instrument suggestions remain source-specific and conditional", () => {
  const guidance = html.slice(end, html.indexOf("    function appendAdviceDetails(", end));
  const c = vm.createContext({});
  vm.runInContext(guidance, c);
  assert.match(c.instrumentGuidance("Acoustic Guitar", "LOW_FREQUENCY"), /rumble/);
  assert.match(c.instrumentGuidance("Kick", "SPECTRAL_OVERLAP"), /listen/i);
  assert.match(c.instrumentGuidance("Speech", "POSSIBLE_FEEDBACK_GROWTH"), /could also be musical/);
  assert.equal(c.instrumentGuidance("Other", "SPECTRAL_OVERLAP"), "");
});
