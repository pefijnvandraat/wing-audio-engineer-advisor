const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
const bridgeCode = html.slice(html.indexOf("    async function checkBridge()"), html.indexOf("    async function refreshAsioDevices()"));
const chatStart = html.indexOf('    async function sendChat()');
const chatCode = html.slice(chatStart, html.indexOf('    if (!openedAsFile && !document.body.classList.contains("chat-window"))', chatStart));
assert.ok(bridgeCode.includes("async function checkBridge") && chatCode.includes('fetch("/api/chat"'));

function createView(fetchChat, health = "enabled") {
  const elements = Object.fromEntries(["chat-question", "chat-message", "chat-response"].map(id => [id, {
    value: "", disabled: false, textContent: "", className: "",
    addEventListener(event, callback) { this[event] = callback; }
  }]));
  const context = vm.createContext({
    dashboardElement: id => elements[id], bridgeDot: {}, bridgeState: {},
    localStorage: { getItem() { throw new Error("storage blocked"); }, setItem() { throw new Error("storage blocked"); } },
    fetch: async (url, options) => url === "/api/healthz"
      ? { ok: true, json: async () => ({ copilotChat: health }) }
      : fetchChat(url, options)
  });
  vm.runInContext("let copilotAvailable = false; let chatPending = false; let chatHasResult = false;\n" + bridgeCode + chatCode, context);
  return { elements, context };
}

function press(view, options = {}) {
  const event = { key: "Enter", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
    isComposing: false, repeat: false, keyCode: 13, prevented: false,
    preventDefault() { this.prevented = true; }, ...options };
  return { event, result: view.elements["chat-question"].keydown(event) };
}

test("only deliberate sends include the existing bounded-context flags", async () => {
  const requests = [];
  const view = createView((url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => ({ response: "Synthetic answer" }) };
  });
  await view.context.checkBridge();
  assert.equal(view.elements["chat-question"].disabled, false);
  assert.equal(requests.length, 0);
  await press(view).result;
  assert.match(view.elements["chat-message"].textContent, /enter a question/i);
  assert.equal(requests.length, 0);
  view.elements["chat-question"].value = "  Synthetic question  ";
  const sent = press(view);
  assert.equal(sent.event.prevented, true);
  await sent.result;
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/chat");
  assert.equal(requests[0].options.method, "POST");
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    question: "Synthetic question", consent: true, includeAudio: true
  });
  assert.equal(view.elements["chat-response"].textContent, "Synthetic answer");
  assert.equal(view.elements["chat-message"].textContent, "");
});

test("health refresh cannot resend a pending question or hide its error", async () => {
  let resolveChat;
  let sends = 0;
  const view = createView(() => {
    sends++;
    return new Promise(resolve => { resolveChat = resolve; });
  });
  await view.context.checkBridge();
  view.elements["chat-question"].value = "Synthetic question";
  const pending = press(view).result;
  await view.context.checkBridge();
  await press(view).result;
  assert.equal(sends, 1);
  resolveChat({ ok: false, json: async () => ({ detail: "Synthetic sign-in required" }) });
  await pending;
  await view.context.checkBridge();
  assert.equal(view.elements["chat-message"].textContent, "Synthetic sign-in required");
  assert.equal(view.elements["chat-question"].disabled, false);
});

test("modified, held, and composing keys do not send", async () => {
  let sends = 0;
  const view = createView(() => { sends++; });
  await view.context.checkBridge();
  view.elements["chat-question"].value = "Synthetic question";
  for (const options of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true },
    { metaKey: true }, { isComposing: true }, { keyCode: 229 }, { key: "a" }]) {
    const pressed = press(view, options);
    await pressed.result;
    assert.equal(pressed.event.prevented, false);
  }
  const repeated = press(view, { repeat: true });
  await repeated.result;
  assert.equal(repeated.event.prevented, true);
  assert.equal(sends, 0);
});

test("bridge-disabled Chat cannot send", async () => {
  let sends = 0;
  const view = createView(() => { sends++; }, "disabled");
  await view.context.checkBridge();
  view.elements["chat-question"].value = "Synthetic question";
  await press(view).result;
  assert.equal(sends, 0);
  assert.equal(view.elements["chat-question"].disabled, true);
  assert.match(view.elements["chat-message"].textContent, /disabled/i);
});

test("Chat window is reused and blocked popups are reported", () => {
  const start = html.indexOf('    dashboardElement("open-chat").addEventListener');
  const end = html.indexOf('    dashboardElement("settings-view").insertBefore', start);
  const code = html.slice(start, end);
  assert.ok(code.includes("window.open"));
  const notice = { textContent: "" };
  const button = { addEventListener(_event, callback) { this.click = callback; } };
  let openCount = 0, navigationCount = 0, focuses = 0;
  const child = { closed: false, location: { href: "about:blank",
    get origin() { return new URL(this.href).origin; },
    replace(url) { navigationCount++; this.href = url; } },
    focus() { focuses++; } };
  const window = { open() { openCount++; return child; } };
  const context = vm.createContext({ window, URL, location: { port: "8795", origin: "http://127.0.0.1:8795" },
    dashboardElement: id => id === "open-chat" ? button : notice,
    document: { getElementById: id => id === "open-chat" ? button : notice } });
  vm.runInContext("let chatWindow = null;\n" + code, context);
  button.click();
  button.click();
  assert.equal(openCount, 1);
  assert.equal(navigationCount, 1);
  assert.equal(focuses, 2);
  child.closed = true;
  window.open = () => null;
  button.click();
  assert.match(notice.textContent, /blocked/i);
});
