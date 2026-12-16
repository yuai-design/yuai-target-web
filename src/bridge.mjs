import { applyPatches } from "./dom.mjs";

/**
 * Parse `<script type="application/yuai-handoff+json">` from a Document or Element.
 */
export function readHandoffEnvelope(doc = globalThis.document) {
  if (!doc) return null;
  const el = doc.querySelector('script[type="application/yuai-handoff+json"]');
  if (!el || !el.textContent) return null;
  return JSON.parse(el.textContent);
}

/**
 * Decode a base64-encoded (optionally HMAC-SHA256 signed) `.ysnap` payload to `Uint8Array`.
 */
export function decodeSnapshotBytes(b64, { stripMac = true } = {}) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  // Signed snapshots are `[32-byte HMAC-SHA256][postcard snapshot]`
  return stripMac && bytes.length > 32 ? bytes.subarray(32) : bytes;
}

/**
 * Convert a Yuai VM `OutputBatch` into `yuai-wire/v1` `BridgeRequest[]`.
 */
export function batchToBridgeRequests(batch) {
  const requests = [];
  for (const cmd of batch.commands || []) {
    requests.push({
      op: "command",
      command_id: cmd.command_id,
      source: cmd.source,
      command: cmd.command,
      args: cmd.args || {},
    });
  }
  for (const d of batch.demands || []) {
    if (d.op === "subscribe") {
      requests.push({
        op: "subscribe",
        demand_id: d.demand_id,
        source: d.source,
        query: d.query,
        args: d.args || {},
      });
    } else if (d.op === "refresh") {
      requests.push({
        op: "refresh",
        demand_id: d.demand_id,
        source: d.source,
        query: d.query,
        args: d.args || {},
      });
    } else if (d.op === "unsubscribe") {
      requests.push({
        op: "unsubscribe",
        demand_id: d.demand_id,
      });
    }
  }
  return requests;
}

/**
 * Create a `resolveStep(vm, firstBatch)` runner for `hydrateRoot` that forwards only
 * remote `DemandOp`s and `CommandInvoke`s to a `yuai-wire/v1` HTTP bridge endpoint.
 */
export function createBridgeResolver(
  bridgeUrl,
  { fetchImpl = globalThis.fetch, headers = {}, maxRounds = 8 } = {}
) {
  return async function resolveStep(vm, firstBatch) {
    const allPatches = [...(firstBatch.patches || [])];
    const allRoutes = [...(firstBatch.routes || [])];
    let current = firstBatch;

    for (let round = 0; round < maxRounds; round++) {
      const requests = batchToBridgeRequests(current);
      if (requests.length === 0) break;

      const res = await fetchImpl(bridgeUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...headers,
        },
        body: JSON.stringify({ requests }),
      });
      if (!res.ok) {
        throw new Error(`Yuai bridge error: HTTP ${res.status}`);
      }
      const reply = await res.json();
      const responses = reply.responses || [];
      if (responses.length === 0) break;

      const nextDemands = [];
      const nextCommands = [];
      for (const msg of responses) {
        if (
          msg.type === "data_result" ||
          msg.type === "stream_delta" ||
          msg.type === "command_result"
        ) {
          const out = JSON.parse(vm.dispatch(JSON.stringify(msg)));
          if (out.patches) allPatches.push(...out.patches);
          if (out.routes) allRoutes.push(...out.routes);
          if (out.demands) nextDemands.push(...out.demands);
          if (out.commands) nextCommands.push(...out.commands);
        }
      }
      current = { demands: nextDemands, commands: nextCommands };
    }

    return { patches: allPatches, routes: allRoutes };
  };
}

/**
 * Connect an SSE stream (`EventSource`) to deliver live `stream_delta` and `data_result`
 * frames directly into a hydrated client VM and patch the DOM.
 */
export function connectBridgeStream(
  streamUrl,
  vm,
  rootEl,
  { EventSourceImpl = globalThis.EventSource, onError } = {}
) {
  const es = new EventSourceImpl(streamUrl);
  const handle = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (
        msg.type === "data_result" ||
        msg.type === "stream_delta" ||
        msg.type === "command_result"
      ) {
        const out = JSON.parse(vm.dispatch(JSON.stringify(msg)));
        if (out.patches && out.patches.length > 0) {
          applyPatches(rootEl, out.patches);
        }
      }
    } catch (err) {
      if (onError) onError(err);
    }
  };
  es.addEventListener("yuai", handle);
  es.onmessage = handle;
  return () => es.close();
}
