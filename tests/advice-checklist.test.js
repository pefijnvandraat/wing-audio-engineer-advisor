const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const modelCode = html.slice(html.indexOf("    class AdviceChecklist {"), html.indexOf("    const liveAdviceChecklist = new AdviceChecklist()"));
assert.ok(modelCode.includes("breakContinuity(group)"));
const modelContext = vm.createContext({ Date, Number, Math });
vm.runInContext(`${modelCode}\nthis.Checklist = AdviceChecklist;`, modelContext);
const Checklist = modelContext.Checklist;
const base = Date.parse("2026-01-01T00:00:00.000Z");
const at = seconds => new Date(base + seconds * 1000).toISOString();
const advice = (kind, input, seconds, severity = "INFO", extra = {}) => ({
  kind, input, severity, observedAt: at(seconds), message: "Synthetic observation",
  evidence: kind === "PEAK" ? "Peak -5.0 dBFS" : "Synthetic evidence",
  source: kind === "PEAK" || kind === "LOW_CREST" ? "ASIO input samples" : "ASIO input FFT",
  suggestedAction: "Inspect this input.", ...extra
});
function state(seconds, items = [], extra = {}) {
  return { active: true, captureId: "capture-a", continuityEpoch: 0, updatedAt: at(seconds),
    adviceEvaluatedAt: at(seconds), spectrumEvaluatedAt: at(seconds), advice: items, ...extra };
}
function push(model, seconds, items, extra) { model.observe(state(seconds, items, extra), base + seconds * 1000); }
function item(model, kind, input, related = "") {
  const group = kind === "PEAK" || kind === "LOW_CREST" ? "LEVEL" : "SPECTRAL";
  return model.items.get(`capture-a:${group}:${kind}:${input}:${related}`);
}

test("distinct windows, not polling frequency, control persistence and counts", () => {
  const m = new Checklist();
  for (let second = 0; second <= 5; second++) {
    const sample = advice("PEAK", 1, second, "WARNING", { evidence: `Peak ${-9 + second} dBFS` });
    push(m, second, [sample]);
    push(m, second, [sample]);
    assert.equal(item(m, "PEAK", 1).qualified, second >= 5);
  }
  const x = item(m, "PEAK", 1);
  assert.equal(x.samples.length, 6);
  assert.equal(Math.max(...x.samples.map(sample => sample.metric)), -4);
  assert.equal(m.eligible(x, base + 5000), true);
  x.holdUntil = base + 35000;
  push(m, 6, []);
  assert.equal(x.active, false);
  assert.equal(m.eligible(x, base + 34000), true);
  assert.equal(m.eligible(x, base + 35000), false);
});

test("improvements require 30 continuous seconds and remain until reviewed", () => {
  const m = new Checklist();
  for (let second = 0; second <= 30; second++) {
    push(m, second, [advice("LOW_FREQUENCY", 4, second)]);
    assert.equal(item(m, "LOW_FREQUENCY", 4).qualified, second >= 30);
  }
  const x = item(m, "LOW_FREQUENCY", 4);
  push(m, 31, []);
  assert.equal(m.eligible(x, base + 31000), true);
  m.review(x, "ACKNOWLEDGED");
  assert.equal(m.eligible(x, base + 31000), false);
  x.pinned = true;
  assert.equal(m.eligible(x, base + 31000), true);
});

test("urgent clipping and possible feedback are independent of normal thresholds", () => {
  const m = new Checklist();
  const alerts = Array.from({ length: 48 }, (_, index) => advice("PEAK", index + 1, 0, "HIGH"));
  alerts.push(advice("POSSIBLE_FEEDBACK_GROWTH", 2, 0, "WARNING"));
  push(m, 0, alerts);
  assert.equal([...m.items.values()].filter(x => x.active && x.available && Checklist.critical(x.advice)).length, 49);
  const feedback = item(m, "POSSIBLE_FEEDBACK_GROWTH", 2);
  assert.equal(feedback.alertVersion, 1);
  m.review(feedback, "ACKNOWLEDGED");
  push(m, 1, [advice("POSSIBLE_FEEDBACK_GROWTH", 2, 1, "WARNING")]);
  assert.equal(feedback.status, "ACKNOWLEDGED");
  assert.equal(feedback.alertVersion, 1);
  assert.equal(feedback.active, true);
  push(m, 2, []);
  assert.equal(feedback.active, false);
});

test("acknowledged peak warnings reopen only when the measurement or severity worsens", () => {
  const m = new Checklist();
  push(m, 0, [advice("PEAK", 1, 0, "HIGH", { evidence: "Peak -3 dBFS" })]);
  const x = item(m, "PEAK", 1);
  m.review(x, "ACKNOWLEDGED");
  push(m, 1, [advice("PEAK", 1, 1, "HIGH", { evidence: "Peak -2.5 dBFS" })]);
  assert.equal(x.status, "ACKNOWLEDGED");
  push(m, 2, [advice("PEAK", 1, 2, "HIGH", { evidence: "Peak -2 dBFS" })]);
  assert.equal(x.status, "NEW");
  assert.equal(x.alertVersion, 2);
});

test("gaps, stale groups, related inputs and new captures never produce false clear claims", () => {
  const m = new Checklist();
  push(m, 0, [advice("PEAK", 1, 0, "HIGH"), advice("SPECTRAL_OVERLAP", 2, 0, "WARNING", { relatedInput: 3 })]);
  const peak = item(m, "PEAK", 1), overlap = item(m, "SPECTRAL_OVERLAP", 2, 3);
  push(m, 4, [], { spectrumEvaluatedAt: at(0) });
  assert.equal(peak.available, false);
  assert.equal(peak.active, true);
  assert.equal(overlap.available, false);
  push(m, 5, [advice("PEAK", 1, 5, "HIGH")]);
  assert.equal(peak.available, true);
  assert.equal(peak.active, true);
  push(m, 6, [], { captureId: "capture-b" });
  assert.equal(m.items.size, 0);
});

test("pinned observations survive capture changes without claiming to be current", () => {
  const m = new Checklist();
  push(m, 0, [advice("PEAK", 1, 0, "HIGH")]);
  const old = item(m, "PEAK", 1);
  old.pinned = true;
  push(m, 1, [advice("PEAK", 1, 1, "HIGH")], { captureId: "capture-b" });
  assert.equal(m.items.size, 2);
  assert.equal(old.active, false);
  assert.equal(old.available, false);
  assert.equal(m.eligible(old, base + 1000), true);
});

test("feedback growth and other measured patterns retain their worst evidence", () => {
  const m = new Checklist();
  push(m, 0, [advice("POSSIBLE_FEEDBACK_GROWTH", 2, 0, "WARNING", { evidence: "Relative narrow-band level proxy rose approximately 4.0 dB" })]);
  const x = item(m, "POSSIBLE_FEEDBACK_GROWTH", 2);
  m.review(x, "ACKNOWLEDGED");
  push(m, 1, [advice("POSSIBLE_FEEDBACK_GROWTH", 2, 1, "WARNING", { evidence: "Relative narrow-band level proxy rose approximately 5.0 dB" })]);
  assert.equal(x.status, "NEW");
  assert.equal(x.alertVersion, 2);
  assert.equal(Checklist.metric(advice("LOW_CREST", 1, 0, "INFO", { evidence: "Measured crest factor 1.4 dB" })), 1.4);
  assert.equal(Checklist.worst("LOW_CREST", [1.4, 1.1]), 1.1);
  assert.equal(Checklist.metric(advice("LOW_FREQUENCY", 1, 0, "INFO", { evidence: "72% of measured energy" })), 72);
});

test("brief clean windows preserve warning hold and acknowledgement; three clean windows reopen it", () => {
  const m = new Checklist();
  for (let second = 0; second <= 5; second++) push(m, second, [advice("PEAK", 1, second, "WARNING")]);
  const x = item(m, "PEAK", 1);
  x.holdUntil = base + 35000;
  m.review(x, "ACKNOWLEDGED");
  push(m, 6, []);
  push(m, 7, [advice("PEAK", 1, 7, "WARNING")]);
  assert.equal(x.status, "ACKNOWLEDGED");
  assert.equal(x.qualified, true);
  assert.equal(x.holdUntil, base + 35000);
  for (let second = 8; second <= 10; second++) push(m, second, []);
  push(m, 11, [advice("PEAK", 1, 11, "WARNING")]);
  assert.equal(x.status, "NEW");
  assert.equal(x.holdUntil, base + 35000);
});

test("brief clean windows do not discard unreviewed improvements or reannounce urgent alerts", () => {
  const m = new Checklist();
  for (let second = 0; second <= 30; second++)
    push(m, second, [advice("LOW_FREQUENCY", 1, second), advice("PEAK", 2, second, "HIGH")]);
  const improvement = item(m, "LOW_FREQUENCY", 1), urgent = item(m, "PEAK", 2);
  push(m, 31, []);
  push(m, 32, [advice("LOW_FREQUENCY", 1, 32), advice("PEAK", 2, 32, "HIGH")]);
  assert.equal(improvement.qualified, true);
  assert.equal(improvement.reviewed, false);
  assert.equal(m.eligible(improvement, base + 32000), true);
  assert.equal(urgent.alertVersion, 1);
  m.breakContinuity("LEVEL");
  push(m, 33, [advice("PEAK", 2, 33, "HIGH")]);
  assert.equal(urgent.alertVersion, 1);
});

test("unavailable windows do not count as a clear, and a resolved warning can qualify again", () => {
  const m = new Checklist();
  for (let second = 0; second <= 5; second++) push(m, second, [advice("PEAK", 1, second, "WARNING")]);
  const x = item(m, "PEAK", 1);
  x.holdUntil = base + 35000;
  m.review(x, "ACKNOWLEDGED");
  push(m, 6, []);
  m.breakContinuity("LEVEL");
  push(m, 7, []);
  assert.equal(x.available, false);
  push(m, 8, [advice("PEAK", 1, 8, "WARNING")]);
  assert.equal(x.status, "ACKNOWLEDGED");
  for (let second = 9; second <= 35; second++) push(m, second, []);
  push(m, 36, [advice("PEAK", 1, 36, "WARNING")]);
  assert.equal(x.status, "NEW");
  assert.equal(x.qualified, false);
  assert.equal(x.holdUntil, 0);
  for (let second = 37; second <= 41; second++) push(m, second, [advice("PEAK", 1, second, "WARNING")]);
  assert.equal(x.qualified, true);
});
