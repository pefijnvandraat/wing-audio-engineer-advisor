const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const renderCode = html.slice(html.indexOf("    function freshWingName("), html.indexOf("    function drawDemoSpectrum()"));
const mappingCode = html.slice(html.indexOf("    function mappingCovers("), html.indexOf("    function instrumentGuidance("));
assert.ok(renderCode.includes("function renderChannels()") && mappingCode.includes("function mappingCovers("));

function node() {
  return {
    children: [], style: {}, dataset: {}, textContent: "", className: "",
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(event, handler) { this[event] = handler; }
  };
}

function setup() {
  const now = Date.now();
  const iso = offset => new Date(now + offset).toISOString();
  const snapshotReport = node();
  snapshotReport.parentElement = node();
  const elements = { "wing-ip": { value: "" }, "selected-source": node(), "tap-point": node(),
    peak: node(), rms: node(), "signal-status": node(), "selected-panel": node(), "selected-empty": node(),
    "snapshot-report": snapshotReport, "snapshot-report-toggle": node(),
    "snapshot-route-scope": node(), "snapshot-route-return": node(), "snapshot-route-fit": node(),
    "snapshot-route-zoom-in": node(), "snapshot-route-zoom-out": node() };
  const channelContainer = node(), selectedTitle = node();
  const context = vm.createContext({
    dashboardElement: id => elements[id], document: { getElementById: id => elements[id], createElement: node },
    channelContainer, selectedTitle, Date, Number, Math,
    freshAudio: () => true, db: value => String(value), demoLevel: () => 0.5,
    channelAdviceSummary: () => ({critical:0,high:0,medium:0,low:0,feedback:false,clipping:false}), setAdviceScope() {},
    openAdviceWindow() {}, returnPanel() {}, demoCurrent: () => false
  });
  vm.runInContext(`let audioState = { active: true, deviceName: "Example WING-USB driver",
      updatedAt: "${iso(0)}", measurements: Array.from({length: 48}, () => ({peakDbfs: -12, rmsDbfs: -20})) };
    let mappings = { deviceName: "Example WING-USB driver", updatedAt: "${iso(-1000)}", mappings: [] };
    let consoleHistoryAvailable = true, lastConsoleProbe = null, lastConsoleProbeFailure = null;
    let consoleMonitor = { active: true, ipAddress: "10.0.0.2", channels: Array.from({length: 40}, (_, i) => i + 1),
      startedAt: "${iso(-20000)}", lastSuccess: "${iso(0)}", lastError: null };
    let consoleObservations = [
      { ipAddress: "10.0.0.2", snapshot: { channel: 1, name: "Synthetic One", nameRetrievedAt: "${iso(-1000)}" } },
      { ipAddress: "10.0.0.2", snapshot: { channel: 2, name: "Synthetic Two", nameRetrievedAt: "${iso(-1000)}" } }
    ];
    let selectedChannel = { number: 1 }, selectedChannelVisible = false, demoChannels = [{number: 1, name: "Demo", phase: 0}], tick = 0;`
    + mappingCode + renderCode, context);
  return { context, elements, channelContainer, selectedTitle, iso };
}

test("selecting a channel again clears it through refreshes; another selection switches directly", () => {
  const t = setup();
  t.context.renderChannels();
  const first = t.channelContainer.children[0], second = t.channelContainer.children[1];
  assert.equal(first.children[0]["aria-pressed"], "false");
  first.children[0].click();
  assert.equal(first["aria-selected"], "true");
  assert.equal(first.children[0]["aria-pressed"], "true");
  assert.equal(t.elements["selected-panel"].hidden, false);
  second.children[0].click();
  assert.equal(first.children[0]["aria-pressed"], "false");
  assert.equal(second.children[0]["aria-pressed"], "true");
  second.children[2].children[0].click();
  assert.equal(second.children[0]["aria-pressed"], "true", "advice buttons do not change selection");
  second.children[0].click();
  assert.equal(second["aria-selected"], "false");
  assert.equal(second.children[0]["aria-pressed"], "false");
  assert.equal(t.elements["selected-panel"].hidden, true);
  assert.equal(t.elements["selected-empty"].hidden, false);
  t.context.renderChannels();
  assert.equal(second.children[0]["aria-pressed"], "false");
  first.children[0].click();
  assert.equal(first.children[0]["aria-pressed"], "true");
});

test("48 live inputs show fresh names only by number, without changing mappings", () => {
  const t = setup();
  t.context.renderChannels();
  assert.equal(t.channelContainer.children.length, 48);
  const first = t.channelContainer.children[0].children[0].children;
  assert.equal(first[0].textContent, "USB 01");
  assert.equal(first[1].children[0].textContent, "Synthetic One");
  assert.match(first[1].children[1].textContent, /by number only \/ routing not verified/);
  assert.equal(t.channelContainer.children[40].children[0].children[1].children[0].textContent, "ASIO input 41");
  assert.equal(vm.runInContext("mappings.mappings.length", t.context), 0);
  t.context.updateLiveMeasurement();
  assert.match(t.selectedTitle.textContent, /USB 01 · Synthetic One/);
  assert.match(t.elements["selected-source"].textContent, /by number only \/ routing not verified/);
});

test("explicit mappings take priority, including input 41, and never fall back to a different channel", () => {
  const t = setup();
  vm.runInContext(`mappings.mappings = [{input: 1, consoleChannel: 2}, {input: 41, consoleChannel: 1}];`, t.context);
  assert.equal(t.context.liveChannelLabel(1).name, "Synthetic Two");
  assert.match(t.context.liveChannelLabel(1).reference, /user-declared mapping \/ routing not verified/);
  assert.equal(t.context.liveChannelLabel(41).name, "Synthetic One");
  vm.runInContext('consoleObservations[1].snapshot.name = ""', t.context);
  assert.equal(t.context.liveChannelLabel(1).name, "ASIO input 01");
  vm.runInContext('mappings.deviceName = "Different driver"', t.context);
  assert.equal(t.context.liveChannelLabel(1).name, "Synthetic One");
});

test("stale, missing, failed, wrong-console and old-session names remain generic", () => {
  const t = setup();
  for (const change of [
    `consoleMonitor.lastError = "failure"`,
    `consoleMonitor.active = false`,
    `consoleMonitor.lastSuccess = "${t.iso(-31000)}"`,
    `consoleMonitor.startedAt = "${t.iso(-500)}"`,
    `consoleObservations[0].snapshot.nameRetrievedAt = "${t.iso(-31000)}"`,
    `consoleObservations[0].snapshot.nameRetrievedAt = "${t.iso(10000)}"`,
    `consoleObservations[0].ipAddress = "10.0.0.3"`,
    `consoleObservations[0].snapshot.name = "   "`,
    `consoleHistoryAvailable = false`,
    `lastConsoleProbeFailure = {ip: "10.0.0.2", at: new Date().toISOString()}`
  ]) {
    const isolated = setup();
    vm.runInContext(change, isolated.context);
    assert.equal(isolated.context.liveChannelLabel(1).name, "ASIO input 01", change);
  }
  t.elements["wing-ip"].value = "10.0.0.3";
  assert.equal(t.context.liveChannelLabel(1).name, "ASIO input 01");
  t.elements["wing-ip"].value = "";
  t.context.freshAudio = () => false;
  assert.equal(t.context.liveChannelLabel(1).name, "ASIO input 01");
});

test("manual probe can use only fresh name reads after that probe, without monitoring", () => {
  const t = setup();
  t.elements["wing-ip"].value = "10.0.0.2";
  vm.runInContext(`consoleMonitor.active = false; lastConsoleProbe = {ip: "10.0.0.2", at: "${t.iso(-5000)}"}`, t.context);
  assert.equal(t.context.liveChannelLabel(1).name, "Synthetic One");
  vm.runInContext(`lastConsoleProbe.at = "${t.iso(-500)}"`, t.context);
  assert.equal(t.context.liveChannelLabel(1).name, "ASIO input 01");
  vm.runInContext(`lastConsoleProbe.at = "${t.iso(-60000)}"; lastConsoleProbe.verifiedAt = "${t.iso(-31000)}"`, t.context);
  assert.equal(t.context.liveChannelLabel(1).name, "ASIO input 01");
  vm.runInContext(`lastConsoleProbe.verifiedAt = "${t.iso(0)}"`, t.context);
  assert.equal(t.context.liveChannelLabel(1).name, "Synthetic One");
});

test("rename, selection, duplicate and untrusted text are handled without mixing in demo", () => {
  const t = setup();
  vm.runInContext('consoleObservations[1].snapshot.name = "<synthetic & duplicate>"', t.context);
  t.context.renderChannels();
  t.channelContainer.children[1].children[0].click();
  assert.equal(vm.runInContext("selectedChannel.number", t.context), 2);
  assert.match(t.selectedTitle.textContent, /<synthetic & duplicate>/);
  vm.runInContext('consoleObservations[1].snapshot.name = "Renamed"; consoleObservations[0].snapshot.name = "Renamed"', t.context);
  t.context.renderChannels();
  t.context.updateLiveMeasurement();
  assert.equal(vm.runInContext("selectedChannel.number", t.context), 2);
  assert.match(t.selectedTitle.textContent, /Renamed/);
  assert.equal(t.channelContainer.children[0].children[0].children[1].children[0].textContent, "Renamed");
  vm.runInContext("audioState.active = false", t.context);
  t.context.renderChannels();
  assert.equal(t.channelContainer.children[0].children[0].children[0].textContent, "WING 01");
  assert.equal(t.channelContainer.children[0].children[0].children[1].children[0].textContent, "Renamed");
  assert.equal(t.channelContainer.children[0].children[1].children[0].style.width, "0%");
  t.context.updateConsoleOnlyMeasurement();
  assert.equal(t.elements.peak.textContent, "—");
  assert.equal(t.elements.rms.textContent, "—");
  assert.equal(t.elements["signal-status"].textContent, "CAPTURE OFF");
  assert.match(t.elements["selected-source"].textContent, /audio capture off/);
  vm.runInContext("consoleMonitor.lastError = 'disconnected'", t.context);
  t.context.renderChannels();
  assert.equal(t.channelContainer.children[0].children[0].children[1].children[0].textContent, "WING channel 01");
  vm.runInContext("consoleMonitor.active = false", t.context);
  t.context.renderChannels();
  assert.equal(t.channelContainer.children[0].children[0].children[1].children[0].textContent, "Demo");
});
