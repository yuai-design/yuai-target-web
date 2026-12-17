/**
 * Tiny zero-dependency Browser DOM Kernel.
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
  Divider: ["hr", null],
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

function cssVarSlug(k) {
  return String(k).replace(/[^a-zA-Z0-9-]/g, "-");
}

function mapHtmlAttr(k) {
  switch (k) {
    case "yuai:role":
    case "a11y-role": return "role";
    case "yuai:label":
    case "a11y-label": return "aria-label";
    case "yuai:hint":
    case "a11y-hint": return "aria-description";
    case "yuai:live":
    case "a11y-live": return "aria-live";
    case "yuai:expanded": return "aria-expanded";
    case "yuai:selected": return "aria-selected";
    case "yuai:disabled": return "aria-disabled";
    case "yuai:test-id": return "data-testid";
    case "yuai:tooltip":
    case "tooltip": return "title";
    case "yuai:autofocus": return "autofocus";
    case "yuai:focus-trap": return "data-yuai-focus-trap";
    case "tooltip-title": return "data-tooltip-title";
    default: return k;
  }
}

const URL_ATTRS = new Set(["href", "src", "action", "formaction"]);
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function sanitizeUrl(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  if (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:text/html")
  ) {
    return "";
  }
  return trimmed;
}

export function sanitizeCssVarValue(raw) {
  return String(raw ?? "").replace(/\/\*|[;{}\r\n]/g, "");
}

const activeFocusTraps = new WeakMap();

function getFocusable(container) {
  if (!container?.querySelectorAll) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
}

function syncFocusTraps(rootEl) {
  if (!rootEl?.querySelectorAll || typeof document === "undefined") return;
  const current = new Set(rootEl.querySelectorAll("[data-yuai-focus-trap]"));
  let tracked = activeFocusTraps.get(rootEl);
  if (!tracked) {
    tracked = new Map();
    activeFocusTraps.set(rootEl, tracked);
  }
  for (const [trapEl, prevFocus] of Array.from(tracked.entries())) {
    if (!current.has(trapEl)) {
      tracked.delete(trapEl);
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function") {
        prevFocus.focus();
      }
    }
  }
  for (const trapEl of current) {
    if (!tracked.has(trapEl)) {
      tracked.set(trapEl, document.activeElement || null);
      const focusables = getFocusable(trapEl);
      if (focusables.length > 0 && typeof focusables[0].focus === "function") {
        focusables[0].focus();
      }
    }
  }
}

function setDomAttr(el, name, value) {
  if (name === "yuai:key") return;
  if (el.hasAttribute("data-y-layer") && (name === "x" || name === "y")) {
    el.style[name === "x" ? "left" : "top"] = `${value}px`;
    return;
  }
  const htmlAttr = mapHtmlAttr(name);
  if (htmlAttr === "class") {
    const base = (el.getAttribute("data-y-classes") || "").split(" ").filter(Boolean);
    const extra = String(value || "").split(/\s+/).filter(Boolean);
    el.className = [...base, ...extra].join(" ");
    return;
  }
  if (htmlAttr === "style") {
    // Preserve `--y-*` CSS custom properties while updating inline declarations
    const savedVars = [];
    for (let i = 0; i < el.style.length; i++) {
      const prop = el.style[i];
      if (prop.startsWith("--y-")) {
        savedVars.push([prop, el.style.getPropertyValue(prop)]);
      }
    }
    const baseStyle = el.getAttribute("data-y-base-style") || "";
    el.style.cssText = [baseStyle, value || ""].filter(Boolean).join("; ");
    for (const [k, v] of savedVars) {
      el.style.setProperty(k, v);
    }
    return;
  }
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
  const safeValue = URL_ATTRS.has(htmlAttr) ? sanitizeUrl(value) : value;
  el.setAttribute(htmlAttr, safeValue);
  if (htmlAttr === "value" && "value" in el) {
    el.value = safeValue;
  }
}

export function createDomNode(node) {
  if (node.kind === "text") {
    const span = document.createElement("span");
    span.setAttribute("data-y", String(node.id));
    span.textContent = node.text;
    return span;
  }
  const rawTag = node.tag.startsWith("web::")
    ? node.tag.slice(5)
    : node.tag.includes("::")
      ? node.tag.replace(/::/g, "-").toLowerCase()
      : node.tag;
  const [htmlTag, defaultStyle] = PRIMITIVE_TAG_MAP[rawTag] || [rawTag, null];
  const el = document.createElement(htmlTag);
  el.setAttribute("data-y", String(node.id));
  if (node.events && node.events.length > 0) {
    el.setAttribute("data-y-on", node.events.join(","));
  }
  const baseClasses = [];
  if (node.style_id) {
    el.classList.add(node.style_id);
    baseClasses.push(node.style_id);
  }
  for (const extra of node.extra_style_ids || []) {
    el.classList.add(extra);
    baseClasses.push(extra);
  }
  if (baseClasses.length > 0) {
    el.setAttribute("data-y-classes", baseClasses.join(" "));
  }
  if (node.tag === "Layer") {
    el.setAttribute("data-y-layer", "");
    if (node.attrs && ("x" in node.attrs || "y" in node.attrs)) {
      const x = node.attrs.x ?? "0";
      const y = node.attrs.y ?? "0";
      const s = `position: fixed; left: ${x}px; top: ${y}px; z-index: 1000`;
      el.setAttribute("data-y-base-style", s);
      el.setAttribute("style", s);
    } else if (defaultStyle) {
      el.setAttribute("data-y-base-style", defaultStyle);
      el.setAttribute("style", defaultStyle);
    }
  } else if (defaultStyle) {
    el.setAttribute("data-y-base-style", defaultStyle);
    el.setAttribute("style", defaultStyle);
  }
  if (node.tag === "Checkbox" && !(node.attrs && "type" in node.attrs)) {
    el.setAttribute("type", "checkbox");
  } else if (node.tag === "Toggle") {
    if (!(node.attrs && "type" in node.attrs)) el.setAttribute("type", "checkbox");
    if (!(node.attrs && ("a11y-role" in node.attrs || "role" in node.attrs))) el.setAttribute("role", "switch");
  }
  for (const [k, v] of Object.entries(node.style_props || {})) {
    el.style.setProperty(`--y-${cssVarSlug(k)}`, sanitizeCssVarValue(v));
  }
  for (const [k, v] of Object.entries(node.attrs || {})) {
    if (node.tag === "Layer" && (k === "x" || k === "y")) continue;
    setDomAttr(el, k, v);
  }
  if (node.props && Object.keys(node.props).length > 0) {
    el.__yuaiProps = { ...node.props };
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
          if (el.hasAttribute("data-y-layer") && (patch.name === "x" || patch.name === "y")) {
            el.style[patch.name === "x" ? "left" : "top"] = "";
            break;
          }
          const htmlAttr = mapHtmlAttr(patch.name);
          if (htmlAttr === "class") {
            el.className = el.getAttribute("data-y-classes") || "";
          } else if (htmlAttr === "style") {
            setDomAttr(el, "style", "");
          } else {
            el.removeAttribute(htmlAttr);
            if (BOOLEAN_ATTRS.has(htmlAttr) && htmlAttr in el) {
              el[htmlAttr] = false;
            }
          }
        }
        break;
      }
      case "set_prop": {
        const el = find(patch.node_id);
        if (el) {
          el.__yuaiProps = el.__yuaiProps || {};
          el.__yuaiProps[patch.name] = patch.value;
        }
        break;
      }
      case "remove_prop": {
        const el = find(patch.node_id);
        if (el && el.__yuaiProps) {
          delete el.__yuaiProps[patch.name];
        }
        break;
      }
      case "set_style_prop": {
        const el = find(patch.node_id);
        if (el) el.style.setProperty(`--y-${cssVarSlug(patch.name)}`, patch.value);
        break;
      }
      case "remove_style_prop": {
        const el = find(patch.node_id);
        if (el) el.style.removeProperty(`--y-${cssVarSlug(patch.name)}`);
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
          const curIdx = Array.prototype.indexOf.call(parent.children, child);
          const adjustedIdx = curIdx >= 0 && curIdx < patch.to_index ? patch.to_index + 1 : patch.to_index;
          const ref = parent.children[adjustedIdx] || null;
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
  syncFocusTraps(rootEl);
}

export function bindEvents(rootEl, onUserEvent) {
  const findListeningTarget = (startEl, eventNames) => {
    let cur = startEl?.closest?.("[data-y-on]");
    while (cur && rootEl.contains(cur)) {
      const allowed = (cur.getAttribute("data-y-on") || "").split(",");
      for (const name of eventNames) {
        if (allowed.includes(name)) return { target: cur, eventName: name };
      }
      cur = cur.parentElement?.closest?.("[data-y-on]");
    }
    return null;
  };

  const handle = (eventNames) => (domEvent) => {
    const names = Array.isArray(eventNames) ? eventNames : [eventNames];
    const match = findListeningTarget(domEvent.target, names);
    if (!match) return;
    const { target, eventName } = match;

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
    } else if (eventName === "hover") {
      payload = domEvent.type === "mouseover";
    }

    onUserEvent({
      type: "user_event",
      node_id: nodeId,
      event: eventName,
      payload,
    });
  };

  const handleFocusTrapTab = (domEvent) => {
    if (domEvent.key !== "Tab") return;
    const trap = domEvent.target?.closest?.("[data-yuai-focus-trap]");
    if (!trap || !rootEl.contains(trap)) return;
    const focusables = getFocusable(trap);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (domEvent.shiftKey && domEvent.target === first) {
      domEvent.preventDefault();
      last.focus?.();
    } else if (!domEvent.shiftKey && domEvent.target === last) {
      domEvent.preventDefault();
      first.focus?.();
    }
  };

  const listeners = [
    ["click", handle("click")],
    ["input", handle("input")],
    ["change", handle("change")],
    ["submit", handle("submit")],
    ["keydown", handleFocusTrapTab],
    ["keydown", handle(["keydown", "key"])],
    ["focusin", handle("focus")],
    ["focusout", handle("blur")],
    ["mouseover", handle("hover")],
    ["mouseout", handle("hover")],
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
