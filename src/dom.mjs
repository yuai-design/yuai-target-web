/**
 * Tiny zero-dependency Browser DOM Kernel (~60 LOC).
 * Works identically in Thin-Kernel (server-driven delta) mode and Client Wasm mode.
 */

const PRIMITIVE_TAG_MAP = {
  Box: ["div", null],
  Column: ["div", "display: flex; flex-direction: column"],
  Row: ["div", "display: flex; flex-direction: row"],
  Spacer: ["div", "flex: 1 1 auto"],
  Heading: ["h1", null],
  Text: ["p", null],
  Span: ["span", null],
  Code: ["pre", null],
  Link: ["a", null],
  Button: ["button", null],
  Input: ["input", null],
  Select: ["select", null],
  Option: ["option", null],
  Checkbox: ["input", null],
  Toggle: ["input", null],
  Form: ["form", null],
  List: ["ul", null],
  Item: ["li", null],
  Layer: ["div", "position: fixed; inset: 0; z-index: 1000"],
  ScrollView: ["div", "overflow: auto"],
  VirtualList: ["div", "overflow: auto"],
};

const BOOLEAN_ATTRS = new Set([
  "disabled",
  "checked",
  "readonly",
  "hidden",
  "selected",
  "autofocus",
  "required",
  "multiple",
  "open",
]);

function mapHtmlAttr(k) {
  switch (k) {
    case "a11y-role": return "role";
    case "a11y-label": return "aria-label";
    case "a11y-hint": return "aria-description";
    case "a11y-live": return "aria-live";
    case "tooltip": return "title";
    case "tooltip-title": return "data-tooltip-title";
    default: return k;
  }
}

function setDomAttr(el, name, value) {
  const htmlAttr = mapHtmlAttr(name);
  if (BOOLEAN_ATTRS.has(htmlAttr)) {
    const truthy = value !== false && value !== "false" && value !== "" && value != null;
    if (truthy) {
      el.setAttribute(htmlAttr, "");
    } else {
      el.removeAttribute(htmlAttr);
    }
    if (htmlAttr in el) {
      el[htmlAttr] = truthy;
    }
    return;
  }
  el.setAttribute(htmlAttr, value);
  if (htmlAttr === "value" && "value" in el) {
    el.value = value;
  }
}

export function createDomNode(node) {
  if (node.kind === "text") {
    const span = document.createElement("span");
    span.setAttribute("data-y", String(node.id));
    span.textContent = node.text;
    return span;
  }
  const [htmlTag, defaultStyle] = PRIMITIVE_TAG_MAP[node.tag] || [node.tag, null];
  const el = document.createElement(htmlTag);
  el.setAttribute("data-y", String(node.id));
  if (node.events && node.events.length > 0) {
    el.setAttribute("data-y-on", node.events.join(","));
  }
  if (node.style_id) {
    el.classList.add(node.style_id);
  }
  for (const extra of node.extra_style_ids || []) {
    el.classList.add(extra);
  }
  if (node.tag === "Layer" && node.attrs && ("x" in node.attrs || "y" in node.attrs)) {
    const x = node.attrs.x ?? "0";
    const y = node.attrs.y ?? "0";
    el.setAttribute("style", `position: fixed; left: ${x}px; top: ${y}px; z-index: 1000`);
  } else if (defaultStyle) {
    el.setAttribute("style", defaultStyle);
  }
  if (node.tag === "Checkbox" && !(node.attrs && "type" in node.attrs)) {
    el.setAttribute("type", "checkbox");
  } else if (node.tag === "Toggle") {
    if (!(node.attrs && "type" in node.attrs)) el.setAttribute("type", "checkbox");
    if (!(node.attrs && ("a11y-role" in node.attrs || "role" in node.attrs))) el.setAttribute("role", "switch");
  }
  for (const [k, v] of Object.entries(node.style_props || {})) {
    el.style.setProperty(`--y-${k}`, v);
  }
  for (const [k, v] of Object.entries(node.attrs || {})) {
    if (node.tag === "Layer" && (k === "x" || k === "y")) continue;
    setDomAttr(el, k, v);
  }
  for (const child of node.children || []) {
    el.appendChild(createDomNode(child));
  }
  return el;
}

export function applyPatches(rootEl, patches) {
  const find = (id) => rootEl.querySelector(`[data-y="${id}"]`);

  for (const patch of patches) {
    switch (patch.op) {
      case "replace_root": {
        rootEl.innerHTML = "";
        for (const node of patch.nodes) {
          rootEl.appendChild(createDomNode(node));
        }
        break;
      }
      case "set_text": {
        const el = find(patch.node_id);
        if (el) el.textContent = patch.text;
        break;
      }
      case "set_attr": {
        const el = find(patch.node_id);
        if (el) {
          setDomAttr(el, patch.name, patch.value);
        }
        break;
      }
      case "remove_attr": {
        const el = find(patch.node_id);
        if (el) {
          const htmlAttr = mapHtmlAttr(patch.name);
          el.removeAttribute(htmlAttr);
          if (BOOLEAN_ATTRS.has(htmlAttr) && htmlAttr in el) {
            el[htmlAttr] = false;
          }
        }
        break;
      }
      case "set_style_prop": {
        const el = find(patch.node_id);
        if (el) el.style.setProperty(`--y-${patch.name}`, patch.value);
        break;
      }
      case "remove_style_prop": {
        const el = find(patch.node_id);
        if (el) el.style.removeProperty(`--y-${patch.name}`);
        break;
      }
      case "replace_node": {
        const el = find(patch.node_id);
        if (el && el.parentNode) {
          el.parentNode.replaceChild(createDomNode(patch.node), el);
        }
        break;
      }
      case "append_child": {
        const parent = find(patch.parent_id);
        if (parent) parent.appendChild(createDomNode(patch.node));
        break;
      }
      case "insert_child": {
        const parent = find(patch.parent_id);
        if (parent) {
          const ref = parent.children[patch.index] || null;
          parent.insertBefore(createDomNode(patch.node), ref);
        }
        break;
      }
      case "move_child": {
        const parent = find(patch.parent_id);
        const child = find(patch.node_id);
        if (parent && child) {
          const ref = parent.children[patch.to_index] || null;
          parent.insertBefore(child, ref);
        }
        break;
      }
      case "remove_node": {
        const el = find(patch.node_id);
        if (el && el.parentNode) el.parentNode.removeChild(el);
        break;
      }
    }
  }
}

export function bindEvents(rootEl, onUserEvent) {
  const handle = (eventName) => (domEvent) => {
    const target = domEvent.target?.closest?.("[data-y-on]");
    if (!target || !rootEl.contains(target)) return;
    const allowed = (target.getAttribute("data-y-on") || "").split(",");
    if (!allowed.includes(eventName)) return;

    const nodeId = Number(target.getAttribute("data-y"));
    let payload = null;
    if (eventName === "input") {
      payload = target.value ?? "";
    } else if (eventName === "change") {
      payload = target.type === "checkbox" ? Boolean(target.checked) : (target.value ?? "");
    } else if (eventName === "submit") {
      domEvent.preventDefault();
      payload = Object.fromEntries(new FormData(target).entries());
    } else if (eventName === "keydown" || eventName === "key") {
      payload = {
        key: domEvent.key,
        code: domEvent.code,
        shift: domEvent.shiftKey,
        ctrl: domEvent.ctrlKey,
        alt: domEvent.altKey,
        meta: domEvent.metaKey,
      };
    }

    onUserEvent({
      type: "user_event",
      node_id: nodeId,
      event: eventName,
      payload,
    });
  };

  const listeners = [
    ["click", handle("click")],
    ["input", handle("input")],
    ["change", handle("change")],
    ["submit", handle("submit")],
    ["keydown", handle("keydown")],
  ];
  for (const [name, fn] of listeners) {
    rootEl.addEventListener(name, fn);
  }
  return () => {
    for (const [name, fn] of listeners) {
      rootEl.removeEventListener(name, fn);
    }
  };
}
