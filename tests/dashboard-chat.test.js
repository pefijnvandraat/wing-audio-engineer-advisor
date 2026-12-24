const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const bridgeCode = html.slice(html.indexOf("    async function checkBridge()"), html.indexOf("    async function refreshAsioDevices()"));
const chatStart = html.indexOf("    function syncChatPreferences()");
const chatCode = html.slice(chatStart, html.indexOf('    if (!document.body.classList.contains("chat-window"))', chatStart));
assert.ok(bridgeCode.includes("async function checkBridge") && chatCode.includes('fetch("/api/chat"'));

function createView(store, fetchChat) {
  const elements = Object.fromEntries(["chat-consent", "chat-audio-consent", "chat-question", "chat-send", "chat-message",
    "chat-response", "chat-preferences-status"].map(id => [id, {
    checked: false, value: "", disabled: false, textContent: "", className: "",
    addEventListener(event, callback) { this[event] = callback; }
  }]));
  const window = { addEventListener(event, callback) { this[event] = callback; } };
  const context = vm.createContext({
    document: { getElementById: id => elements[id] }, window, localStorage: store,
    bridgeDot: {}, bridgeState: {},
    fetch: async (url, options) => url === "/api/healthz"
      ? { ok: true, json: async () => ({ copilotChat: "enabled" }) }
      : fetchChat(url, options)
  });
  vm.runInContext(`let copilotAvailable = false; let chatPending = false; let chatHasResult = false;
    let chatPreferencesAvailable = false;
    const chatPreferenceKeys = { consent: "wing-advisor-chat-consent", audio: "wing-advisor-chat-audio-consent" };\n`
    + bridgeCode + chatCode, context);
  return { elements, window, context };
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    values
  };
}

function change(view, id, checked) {
  const element = view.elements[id];
  element.checked = checked;
  element.change({ target: element });
}

test("choices persist independently and revocations apply across views", async () => {
  const store = memoryStorage();
  const first = createView(store, () => { throw new Error("No request expected"); });
  await first.context.checkBridge();
  assert.equal(first.elements["chat-consent"].checked, false);
  assert.equal(first.elements["chat-audio-consent"].checked, false);
  change(first, "chat-consent", true);
  change(first, "chat-audio-consent", true);
  const reopened = createView(store, () => { throw new Error("No request expected"); });
  await reopened.context.checkBridge();
  assert.equal(reopened.elements["chat-consent"].checked, true);
  assert.equal(reopened.elements["chat-audio-consent"].checked, true);
  change(first, "chat-audio-consent", false);
  reopened.window.storage({ key: "wing-advisor-chat-audio-consent" });
  assert.equal(reopened.elements["chat-consent"].checked, true);
  assert.equal(reopened.elements["chat-audio-consent"].checked, false);
  change(first, "chat-consent", false);
  reopened.window.storage({ key: "wing-advisor-chat-consent" });
  assert.equal(reopened.elements["chat-send"].disabled, true);
  assert.deepEqual([...store.values.keys()].sort(), ["wing-advisor-chat-audio-consent", "wing-advisor-chat-consent"]);
});

test("chat refresh and consent changes cannot resend or hide an error", async () => {
  const store = memoryStorage();
  let resolveChat;
  let sends = 0;
  const view = createView(store, url => {
    assert.equal(url, "/api/chat");
    sends++;
    return new Promise(resolve => { resolveChat = resolve; });
  });
  await view.context.checkBridge();
  assert.equal(view.elements["chat-question"].disabled, false);
  assert.equal(view.elements["chat-send"].disabled, true);
  change(view, "chat-consent", true);
  view.elements["chat-question"].value = "Synthetic question";
  const pending = view.elements["chat-send"].click();
  await view.context.checkBridge();
  change(view, "chat-consent", false);
  change(view, "chat-consent", true);
  assert.equal(view.elements["chat-send"].disabled, true);
  await view.elements["chat-send"].click();
  assert.equal(sends, 1);
  resolveChat({ ok: false, json: async () => ({ detail: "Synthetic sign-in required" }) });
  await pending;
  await view.context.checkBridge();
  assert.equal(view.elements["chat-message"].textContent, "Synthetic sign-in required");
  assert.equal(view.elements["chat-send"].disabled, false);
});

test("unavailable browser storage prevents sending", async () => {
  const view = createView({ getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } },
    () => { throw new Error("No request expected"); });
  await view.context.checkBridge();
  change(view, "chat-consent", true);
  assert.equal(view.elements["chat-consent"].checked, false);
  assert.equal(view.elements["chat-send"].disabled, true);
  assert.match(view.elements["chat-preferences-status"].textContent, /could not be saved/);
});

test("revoked consent is checked again before sending", async () => {
  const store = memoryStorage();
  const first = createView(store, () => { throw new Error("No request expected"); });
  const second = createView(store, () => { throw new Error("No request expected"); });
  await second.context.checkBridge();
  change(first, "chat-consent", true);
  second.window.storage({ key: "wing-advisor-chat-consent" });
  second.elements["chat-question"].value = "Synthetic question";
  change(first, "chat-consent", false);
  await second.elements["chat-send"].click();
  assert.equal(second.elements["chat-consent"].checked, false);
  assert.equal(second.elements["chat-send"].disabled, true);
});

test("Chat window is reused and blocked popups are reported", () => {
  const start = html.indexOf('    document.getElementById("open-chat").addEventListener');
  const end = html.indexOf('    document.getElementById("settings-view").insertBefore', start);
  const code = html.slice(start, end);
  assert.ok(code.includes("window.open"));
  const notice = { textContent: "" };
  const button = { addEventListener(_event, callback) { this.click = callback; } };
  let openCount = 0;
  let navigationCount = 0;
  let focuses = 0;
  const child = { closed: false, location: { href: "about:blank",
    get origin() { return new URL(this.href).origin; },
    replace(url) { navigationCount++; this.href = url; } },
    focus() { focuses++; } };
  const window = { open() { openCount++; return child; } };
  const context = vm.createContext({ window, URL, location: { port: "8795", origin: "http://127.0.0.1:8795" },
    document: { getElementById: id => id === "open-chat" ? button : notice } });
  vm.runInContext("let chatWindow = null;\n" + code, context);
  button.click();
  button.click();
  assert.equal(openCount, 1);
  assert.equal(navigationCount, 1);
  assert.equal(focuses, 2);
  const reopenedButton = { addEventListener(_event, callback) { this.click = callback; } };
  const reopened = vm.createContext({ window, URL, location: { port: "8795", origin: "http://127.0.0.1:8795" },
    document: { getElementById: id => id === "open-chat" ? reopenedButton : notice } });
  vm.runInContext("let chatWindow = null;\n" + code, reopened);
  reopenedButton.click();
  assert.equal(openCount, 2);
  assert.equal(navigationCount, 1, "A new opener must not navigate away from an existing draft.");
  child.closed = true;
  window.open = () => null;
  button.click();
  assert.match(notice.textContent, /blocked/i);
});
