const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const html = fs.readFileSync("index.html", "utf8");
const start = html.indexOf("    function analyzeSavedSnapshot(");
const end = html.indexOf("    function renderSnapshotAnalysis()", start);
const analyze = vm.runInNewContext(`${html.slice(start, end)}; analyzeSavedSnapshot`);
const strip = (source, main, overrides = {}) => ({
  name: "Synthetic", mute: false,
  in: { conn: { grp: "LCL", in: source }, set: { srcauto: false, altsrc: false } },
  main, send: {}, flt: { lc: false }, ...overrides
});
const snapshot = channels => ({ ae_data: { ch: channels, aux: {}, io: { in: { LCL: {
  1: { mute: false }, 2: { mute: false }, 3: { mute: true }, 4: { mute: false }
} } } } });

test("groups and ranks supported potential issues across the whole snapshot", () => {
  const raw = snapshot({
    1: strip(1, { 1: { on: true, pre: true } }, { name: "Kick", flt: { lc: true, lcf: 300 } }),
    2: strip(1, { 1: { on: true, pre: false } }, { name: "Kick split" }),
    3: strip(3, { 2: { on: true, pre: false } }, { name: "Muted source" }),
    4: strip(3, { 2: { on: true, pre: false } }, { name: "Muted split" })
  });
  const before = JSON.stringify(raw), result = analyze(raw);
  assert.equal(JSON.stringify(raw), before);
  assert.equal(result.items.length, 3);
  assert.match(result.items[0].title, /Muted/);
  assert.match(result.items[0].detail, /Channel 03.*Muted source.*Channel 04.*Muted split/);
  assert.match(result.items[1].title, /twice/);
  assert.match(result.items[1].detail, /Main 1/);
  assert.match(result.items[2].title, /low-cut/i);
});

test("distinct FOH and stream destinations are not considered doubled", () => {
  const result = analyze(snapshot({
    1: strip(1, { 1: { on: true, pre: false } }),
    2: strip(1, { 3: { on: true, pre: false } })
  }));
  assert.equal(result.items.length, 0);
  assert.equal(result.complete, true);
});

test("missing selection, internal sources, off channels and invalid values are not guessed", () => {
  const raw = snapshot({
    1: strip(3, { 1: { on: true, pre: true } }, { in: { conn: { grp: "LCL", in: 3 } } }),
    2: strip(3, { 1: { on: true, pre: true } }, { mute: true }),
    3: strip(3, { 1: { on: false, pre: true } }, { flt: { lc: true, lcf: 1000 } }),
    4: strip(1, { 1: { on: true, pre: true, lvl: "-oo" } }),
    5: strip(1, { 1: { on: true, pre: "yes" } }, { flt: { lc: true, lcf: 99999 } }),
    6: strip(1, { 1: { on: true, pre: true } }, { in: { conn: { grp: "MAIN", in: 1 }, set: { srcauto: false, altsrc: false } } }),
    7: strip(3, { 1: { on: true, pre: true } }, { in: { conn: { grp: "LCL", in: 3 }, set: { srcauto: true, altsrc: false } } })
  });
  const result = analyze(raw);
  assert.equal(result.complete, false);
  assert.equal(result.items.length, 0);
});

test("a supported pre-fader route appears only when enabled", () => {
  const result = analyze(snapshot({
    1: strip(1, { 2: { on: true, pre: true }, 3: { on: false, pre: true } })
  }));
  assert.equal(result.items.length, 1);
  assert.match(result.items[0].detail, /Main 2/);
  assert.equal(result.complete, true);
});
