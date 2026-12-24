// Runs the script of module-alert.html against a minimal DOM.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "../assets/module-alert.html"), "utf8");
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];

class Element {
  constructor() {
    this.children = [];
    this.listeners = {};
    this.className = "";
    this.textContent = "";
    this.hidden = false;
    this.classList = {
      toggle: (name, on) => {
        const names = this.className.split(" ").filter((n) => n && n !== name);
        this.className = (on ? [...names, name] : names).join(" ");
      },
    };
  }
  appendChild(child) {
    this.children.push(child);
  }
  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }
}

function open(invoke = async () => {}) {
  const ids = {};
  for (const [, id] of html.matchAll(/ id="([^"]+)"/g)) ids[id] = new Element();
  const timers = new Map();
  const calls = [];
  const window = {
    __TAURI_INTERNALS__: {
      invoke: (cmd, args) => {
        calls.push([cmd, args && { ...args }]);
        return invoke(cmd, args);
      },
    },
  };
  vm.runInNewContext(source, {
    window,
    document: { getElementById: (id) => ids[id], createElement: () => new Element() },
    setTimeout: (fn) => timers.set(timers.size + 1, fn).size,
    clearTimeout: (id) => timers.delete(id),
  });
  const row = (name) => {
    const el = ids.list.children.find((r) => r.children[0].children[0].textContent === name);
    if (!el) return undefined;
    const [top, msg, start] = el.children;
    return { badge: top.children[1].textContent, msg: msg.textContent, start };
  };
  return {
    ids,
    calls,
    row,
    set: window.__awModuleAlert.setStatus,
    heading: () => ids.heading.textContent,
    subtitle: () => ids.subtitle.textContent,
    expireTimers: () => [...timers.values()].forEach((fn) => fn()),
  };
}

const TRYING = /is trying to restart/;
const settle = () => new Promise((resolve) => setImmediate(resolve));

(async () => {
  // Being restarted: no button, nothing for the user to do.
  let w = open();
  w.set("aw-a", "Restarting in 2 seconds", "restarting");
  assert.equal(w.heading(), "A module stopped");
  assert.match(w.subtitle(), /is trying to restart it automatically/);
  assert.equal(w.row("aw-a").badge, "Restarting");
  assert.equal(w.row("aw-a").start.hidden, true);
  w.set("aw-b", "Restarting in 2 seconds", "restarting");
  assert.equal(w.heading(), "Some modules stopped");
  assert.match(w.subtitle(), /is trying to restart them automatically/);

  // Given up: the window no longer claims to be trying, and offers to start it.
  w = open();
  w.set("aw-a", "Restarting in 8 seconds", "restarting");
  w.set("aw-a", "Left off", "stopped");
  assert.equal(
    w.subtitle(),
    "ActivityWatch tried to restart it and gave up. It stays off until you start it.",
  );
  assert.equal(w.row("aw-a").badge, "Stopped");
  assert.equal(w.row("aw-a").start.hidden, false);
  w.set("aw-b", "Left off", "stopped");
  assert.equal(
    w.subtitle(),
    "ActivityWatch tried to restart them and gave up. They stay off until you start them.",
  );

  // One of each: both are named.
  w.set("aw-b", "Restarting in 2 seconds", "restarting");
  assert.equal(
    w.subtitle(),
    "ActivityWatch is still trying to restart aw-b. It gave up on aw-a, which stays off until you start it.",
  );
  // Started again is not yet running: it may end again in a moment.
  w.set("aw-b", "Started again", "started");
  assert.equal(w.row("aw-b").badge, "Started");
  assert.match(w.subtitle(), /still trying to restart aw-b/);
  // Once it stays up it is not counted any more.
  w.expireTimers();
  assert.equal(w.row("aw-b").badge, "Running");
  assert.equal(w.heading(), "A module stopped");
  assert.doesNotMatch(w.subtitle(), TRYING);

  // The button starts that module, once, and the row follows.
  w.row("aw-a").start.listeners.click();
  assert.deepEqual(w.calls, [["start_stopped_module", { name: "aw-a" }]]);
  assert.equal(w.row("aw-a").badge, "Starting");
  assert.equal(w.row("aw-a").start.hidden, true);
  w.set("aw-a", "Started again", "started");
  assert.equal(w.row("aw-a").badge, "Started");
  w.expireTimers();
  assert.equal(w.row("aw-a").badge, "Running");
  assert.equal(w.heading(), "Modules are running again");

  // Switched off by the user: neither a problem nor running.
  w.set("aw-a", "Switched off.", "off");
  assert.equal(w.row("aw-a").badge, "Off");
  assert.equal(w.heading(), "Nothing left to do here");

  // Ends again before it counts as running: the check is dropped.
  w = open();
  w.set("aw-a", "Restarting in 2 seconds", "restarting");
  w.set("aw-a", "Started again", "started");
  w.set("aw-a", "Left off", "stopped");
  w.expireTimers();
  assert.equal(w.row("aw-a").badge, "Stopped");

  // A start that never reports back, or is refused, brings the button back.
  w = open();
  w.set("aw-a", "Left off", "stopped");
  w.row("aw-a").start.listeners.click();
  w.expireTimers();
  assert.equal(w.row("aw-a").msg, "Couldn’t start it.");
  assert.equal(w.row("aw-a").start.hidden, false);
  w = open(async () => {
    throw "no such place";
  });
  w.set("aw-a", "Left off", "stopped");
  w.row("aw-a").start.listeners.click();
  await settle();
  assert.equal(w.row("aw-a").msg, "Couldn’t start it: no such place");
  assert.equal(w.row("aw-a").start.hidden, false);

  // The log button, and its error.
  w.ids["open-logs"].listeners.click();
  assert.equal(w.calls.at(-1)[0], "open_log_folder");
  await settle();
  assert.equal(w.ids["log-error"].textContent, "no such place");

  // Ordinary starts and stops of modules that are not listed add no row.
  w = open();
  w.set("aw-c", "Started again", "started");
  w.set("aw-c", "Switched off.", "off");
  assert.equal(w.row("aw-c"), undefined);

  console.log("module alert window: ok");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
