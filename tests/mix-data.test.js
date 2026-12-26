const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const html = fs.readFileSync("index.html", "utf8");
const start = html.indexOf("  function validMixSpectrum(");
const end = html.indexOf("  function openOriginalMix()", start);
const validMixSpectrum = vm.runInNewContext(`${html.slice(start, end)}\nvalidMixSpectrum`);

test("spectrum readings require a complete calibrated 4096-point window", () => {
  const sample = { sampleRate: 48000, bins: Array.from({ length: 2049 }, (_, i) =>
    ({ frequencyHz: i * 48000 / 4096, levelDbfs: -80 })) };
  assert.equal(validMixSpectrum(sample), true);
  assert.equal(validMixSpectrum({ ...sample, bins: sample.bins.slice(0, -1) }), false);
  sample.bins[12].levelDbfs = null;
  assert.equal(validMixSpectrum(sample), false);
  sample.bins[12].levelDbfs = "-Infinity";
  assert.equal(validMixSpectrum(sample), true);
  sample.bins[12].frequencyHz = 0;
  assert.equal(validMixSpectrum(sample), false);
});
