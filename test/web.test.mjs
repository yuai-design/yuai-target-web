import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  createDomNode,
  applyPatches,
  bindEvents,
  hydrateRoot,
  hydrateFromHandoff,
} from "../src/index.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");

// Minimal in-memory DOM shim sufficient for exercising the zero-dependency DOM kernel.
class FakeStyle {
  constructor() {
    this._props = new Map();
    this._cssText = "";
  }
  get length() {
    return this._props.size;
  }
  setProperty(k, v) {
    this._props.set(k, String(v));
    this._syncIndexed();
  }
  getPropertyValue(k) {
    return this._props.get(k) || "";
  }
  removeProperty(k) {
    this._props.delete(k);
    this._syncIndexed();
  }
  get cssText() {
    return this._cssText;
  }
  set cssText(val) {
    this._cssText = String(val);
    this._props.clear();
    this._syncIndexed();
  }
  _syncIndexed() {
    let i = 0;
    for (const k of this._props.keys()) {
      this[i++] = k;
    }
  }
}

class FakeClassList {
  constructor(el) {
    this._el = el;
  }
  add(...names) {
    const set = new Set((this._el.className || "").split(/\s+/).filter(Boolean));
    for (const n of names) set.add(n);
    this._el.className = [...set].join(" ");
  }
  contains(name) {
    return (this._el.className || "").split(/\s+/).includes(name);
  }
}

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.textContent = "";
    this.className = "";
    this.classList = new FakeClassList(this);
    this.style = new FakeStyle();
    this._listeners = new Map();
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.type = "";
  }
  get parentElement() {
    return this.parentNode;
  }
  set innerHTML(val) {
    if (val === "") {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
    }
  }
  setAttribute(k, v) {
    const str = String(v);
    this.attrs.set(k, str);
    if (k === "type") this.type = str;
    if (k === "class") this.className = str;
    if (k === "style") this.style.cssText = str;
  }
  getAttribute(k) {
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  hasAttribute(k) {
    return this.attrs.has(k);
  }
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!ref) {
      this.children.push(child);
    } else {
      const idx = this.children.indexOf(ref);
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
    }
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  replaceChild(newChild, oldChild) {
    const idx = this.children.indexOf(oldChild);
    if (idx >= 0) {
      if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
      oldChild.parentNode = null;
      newChild.parentNode = this;
      this.children[idx] = newChild;
    }
    return oldChild;
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  matches(selector) {
    if (selector === "[data-y-on]") return this.hasAttribute("data-y-on");
    const m = selector.match(/^\[data-y="([^"]+)"\]$/);
    if (m) return this.getAttribute("data-y") === m[1];
    return false;
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelector(selector) {
    for (const c of this.children) {
      if (c.matches(selector)) return c;
      const found = c.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev) {
    const eventObj = { target: this, preventDefault() {}, ...ev };
    let cur = this;
    while (cur) {
      const fns = cur._listeners.get(eventObj.type);
      if (fns) {
        for (const fn of fns) fn(eventObj);
      }
      cur = cur.parentNode;
    }
  }
}

globalThis.document = {
  createElement(tag) {
    return new FakeElement(tag);
  },
};

test("web.port.json is a valid Yuai port manifest", () => {
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "web.port.json"), "utf8"));
  assert.equal(typeof manifest.version, "number");
  assert.ok(Array.isArray(manifest.ports), "ports should be an array");
  assert.ok(manifest.ports.length > 0, "ports should not be empty");
  const webPort = manifest.ports.find((p) => p.name === "web");
  assert.ok(webPort, "expected a 'web' port entry in web.port.json");
});

test("createDomNode maps primitives, styles, a11y attrs, props, and children", () => {
  const tree = createDomNode({
    id: 1,
    kind: "element",
    tag: "Column",
    style_id: "y-card",
    extra_style_ids: ["y-elevated"],
    style_props: { accent_color: "#2563eb" },
    attrs: {
      "yuai:label": "Main Panel",
      "yuai:test-id": "main-panel",
      class: "custom",
    },
    props: { count: 42 },
    children: [
      { id: 2, kind: "text", text: "Hello Yuai" },
      {
        id: 3,
        kind: "element",
        tag: "Toggle",
        attrs: { checked: "true", disabled: "true" },
        events: ["change"],
      },
      {
        id: 4,
        kind: "element",
        tag: "Layer",
        attrs: { x: "12", y: "34" },
      },
      {
        id: 5,
        kind: "element",
        tag: "web::section",
      },
    ],
  });

  assert.equal(tree.tagName, "DIV");
  assert.equal(tree.getAttribute("data-y"), "1");
  assert.equal(tree.getAttribute("aria-label"), "Main Panel");
  assert.equal(tree.getAttribute("data-testid"), "main-panel");
  assert.equal(tree.className, "y-card y-elevated custom");
  assert.equal(tree.style.getPropertyValue("--y-accent-color"), "#2563eb");
  assert.deepEqual(tree.__yuaiProps, { count: 42 });

  const [textEl, toggleEl, layerEl, sectionEl] = tree.children;
  assert.equal(textEl.tagName, "SPAN");
  assert.equal(textEl.textContent, "Hello Yuai");

  assert.equal(toggleEl.tagName, "INPUT");
  assert.equal(toggleEl.getAttribute("type"), "checkbox");
  assert.equal(toggleEl.getAttribute("role"), "switch");
  assert.equal(toggleEl.checked, true);
  assert.equal(toggleEl.disabled, true);
  assert.equal(toggleEl.getAttribute("data-y-on"), "change");

  assert.equal(layerEl.hasAttribute("data-y-layer"), true);
  assert.match(layerEl.getAttribute("style"), /left: 12px; top: 34px/);

  assert.equal(sectionEl.tagName, "SECTION");
});

test("applyPatches handles all patch operations", () => {
  const root = document.createElement("div");
  applyPatches(root, [
    {
      op: "replace_root",
      nodes: [
        {
          id: 1,
          kind: "element",
          tag: "Box",
          children: [
            { id: 2, kind: "text", text: "first" },
            { id: 3, kind: "text", text: "second" },
          ],
        },
      ],
    },
    { op: "set_text", node_id: 2, text: "first-updated" },
    { op: "set_attr", node_id: 1, name: "yuai:role", value: "region" },
    { op: "set_prop", node_id: 1, name: "meta", value: { ok: true } },
    { op: "set_style_prop", node_id: 1, name: "gap", value: "8px" },
    { op: "append_child", parent_id: 1, node: { id: 4, kind: "text", text: "third" } },
    { op: "insert_child", parent_id: 1, index: 1, node: { id: 5, kind: "text", text: "inserted" } },
    { op: "move_child", parent_id: 1, node_id: 4, to_index: 0 },
  ]);

  const box = root.querySelector('[data-y="1"]');
  assert.equal(box.getAttribute("role"), "region");
  assert.deepEqual(box.__yuaiProps, { meta: { ok: true } });
  assert.equal(box.style.getPropertyValue("--y-gap"), "8px");
  assert.deepEqual(
    box.children.map((c) => c.getAttribute("data-y")),
    ["4", "2", "5", "3"]
  );
  assert.equal(root.querySelector('[data-y="2"]').textContent, "first-updated");

  applyPatches(root, [
    { op: "remove_attr", node_id: 1, name: "yuai:role" },
    { op: "remove_prop", node_id: 1, name: "meta" },
    { op: "remove_style_prop", node_id: 1, name: "gap" },
    { op: "replace_node", node_id: 5, node: { id: 6, kind: "text", text: "replaced" } },
    { op: "remove_node", node_id: 3 },
  ]);

  assert.equal(box.getAttribute("role"), null);
  assert.equal("meta" in box.__yuaiProps, false);
  assert.equal(box.style.getPropertyValue("--y-gap"), "");
  assert.deepEqual(
    box.children.map((c) => c.getAttribute("data-y")),
    ["4", "2", "6"]
  );
  assert.equal(root.querySelector('[data-y="6"]').textContent, "replaced");
});

test("bindEvents delegates click, input, change, keydown, hover and unbinds cleanly", () => {
  const root = document.createElement("div");
  applyPatches(root, [
    {
      op: "replace_root",
      nodes: [
        {
          id: 10,
          kind: "element",
          tag: "Button",
          events: ["click", "hover"],
          children: [{ id: 11, kind: "text", text: "Go" }],
        },
        {
          id: 12,
          kind: "element",
          tag: "Input",
          events: ["input", "key"],
        },
        {
          id: 13,
          kind: "element",
          tag: "Checkbox",
          events: ["change"],
        },
      ],
    },
  ]);

  const received = [];
  const unbind = bindEvents(root, (ev) => received.push(ev));

  const label = root.querySelector('[data-y="11"]');
  label.dispatchEvent({ type: "click" });
  label.dispatchEvent({ type: "mouseover" });
  label.dispatchEvent({ type: "mouseout" });

  const input = root.querySelector('[data-y="12"]');
  input.value = "hello";
  input.dispatchEvent({ type: "input" });
  input.dispatchEvent({
    type: "keydown",
    key: "Enter",
    code: "Enter",
    shiftKey: false,
    ctrlKey: true,
    altKey: false,
    metaKey: false,
  });

  const cb = root.querySelector('[data-y="13"]');
  cb.checked = true;
  cb.dispatchEvent({ type: "change" });

  assert.deepEqual(received, [
    { type: "user_event", node_id: 10, event: "click", payload: null },
    { type: "user_event", node_id: 10, event: "hover", payload: true },
    { type: "user_event", node_id: 10, event: "hover", payload: false },
    { type: "user_event", node_id: 12, event: "input", payload: "hello" },
    {
      type: "user_event",
      node_id: 12,
      event: "key",
      payload: { key: "Enter", code: "Enter", shift: false, ctrl: true, alt: false, meta: false },
    },
    { type: "user_event", node_id: 13, event: "change", payload: true },
  ]);

  unbind();
  label.dispatchEvent({ type: "click" });
  assert.equal(received.length, 6, "no events after unbind");
});

test("hydrateRoot dispatches events, applies patches, forwards routes, and cleans up on destroy", async () => {
  const root = document.createElement("div");
  applyPatches(root, [
    {
      op: "replace_root",
      nodes: [
        {
          id: 1,
          kind: "element",
          tag: "Button",
          events: ["click"],
          children: [{ id: 2, kind: "text", text: "Count: 0" }],
        },
      ],
    },
  ]);

  let freed = false;
  const routes = [];
  const vm = {
    dispatch(evJson) {
      const ev = JSON.parse(evJson);
      assert.equal(ev.node_id, 1);
      return JSON.stringify({
        patches: [{ op: "set_text", node_id: 2, text: "Count: 1" }],
        routes: [{ path: "/done" }],
      });
    },
    snapshot: () => new Uint8Array([1, 2, 3]),
    free() {
      freed = true;
    },
  };

  const handle = hydrateRoot(root, vm, undefined, {
    onRoute: (r) => routes.push(r),
  });

  root.querySelector('[data-y="1"]').dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(root.querySelector('[data-y="2"]').textContent, "Count: 1");
  assert.deepEqual(routes, [{ path: "/done" }]);
  assert.deepEqual(handle.snapshot(), new Uint8Array([1, 2, 3]));

  handle.destroy();
  assert.equal(freed, true);
});

test("hydrateFromHandoff fetches bundle, strips 32-byte MAC, and resolves bridge batches", async () => {
  const root = document.createElement("div");
  applyPatches(root, [
    {
      op: "replace_root",
      nodes: [
        {
          id: 1,
          kind: "element",
          tag: "Button",
          events: ["click"],
          children: [{ id: 2, kind: "text", text: "Load" }],
        },
      ],
    },
  ]);

  // 32-byte MAC prefix + 4-byte snapshot body
  const macAndSnap = new Uint8Array(36);
  macAndSnap.fill(0xaa, 0, 32);
  macAndSnap.set([0xde, 0xad, 0xbe, 0xef], 32);
  const b64Snap = Buffer.from(macAndSnap).toString("base64");

  const bridgeCalls = [];
  const fakeFetch = async (url, opts = {}) => {
    if (url === "https://example.test/app.ybc") {
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return new Uint8Array([9, 8, 7]).buffer;
        },
      };
    }
    if (url === "https://example.test/_yuai/bridge") {
      const body = JSON.parse(opts.body);
      bridgeCalls.push(body);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            responses: [
              { type: "data_result", demand_id: "d1", data: { title: "Loaded!" } },
            ],
          };
        },
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  let restoredBundle = null;
  let restoredSnap = null;
  const handle = await hydrateFromHandoff(
    root,
    {
      version: 1,
      bundle_url: "https://example.test/app.ybc",
      snapshot: b64Snap,
      bridge_url: "https://example.test/_yuai/bridge",
    },
    {
      fetchImpl: fakeFetch,
      restoreVm(bundleBytes, snapBytes) {
        restoredBundle = bundleBytes;
        restoredSnap = snapBytes;
        return {
          dispatch(msgJson) {
            const msg = JSON.parse(msgJson);
            if (msg.type === "user_event") {
              return JSON.stringify({
                patches: [],
                demands: [
                  { op: "subscribe", demand_id: "d1", source: "api", query: "title", args: {} },
                ],
                commands: [
                  { command_id: 1, source: "api", command: "ping", args: {} },
                ],
              });
            }
            if (msg.type === "data_result") {
              return JSON.stringify({
                patches: [{ op: "set_text", node_id: 2, text: msg.data.title }],
              });
            }
            return JSON.stringify({ patches: [] });
          },
          snapshot: () => snapBytes,
          free() {},
        };
      },
    }
  );

  assert.deepEqual([...restoredBundle], [9, 8, 7]);
  assert.deepEqual([...restoredSnap], [0xde, 0xad, 0xbe, 0xef]);

  root.querySelector('[data-y="1"]').dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(bridgeCalls.length, 1);
  assert.equal(bridgeCalls[0].requests.length, 2);
  assert.equal(bridgeCalls[0].requests[0].op, "command");
  assert.equal(bridgeCalls[0].requests[1].op, "subscribe");
  assert.equal(root.querySelector('[data-y="2"]').textContent, "Loaded!");

  handle.destroy();
});
