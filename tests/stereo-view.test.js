const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const end = html.indexOf("    function instrumentGuidance(");

test("instrument suggestions remain source-specific and conditional", () => {
  const guidance = html.slice(end, html.indexOf("    function appendAdviceDetails(", end));
  const c = vm.createContext({});
  vm.runInContext(guidance, c);
  assert.match(c.instrumentGuidance("Acoustic Guitar", "LOW_FREQUENCY"), /rumble/);
  assert.match(c.instrumentGuidance("Kick", "SPECTRAL_OVERLAP"), /listen/i);
  assert.match(c.instrumentGuidance("Speech", "POSSIBLE_FEEDBACK_GROWTH"), /could also be musical/);
  assert.equal(c.instrumentGuidance("Other", "SPECTRAL_OVERLAP"), "");
});
