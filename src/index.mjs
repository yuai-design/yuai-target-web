export { createDomNode, applyPatches, bindEvents } from "./dom.mjs";

import { applyPatches, bindEvents } from "./dom.mjs";

function decodeBase64Bytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function batchToBridgeRequests(batch) {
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
    if (d.op === "subscribe" || d.op === "refresh") {
      requests.push({
        op: d.op,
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

function createDefaultBridgeResolver(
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
 * Hydrate an SSR-rendered Yuai root element in the browser using a `YuaiVm` instance
 * and a `resolveStep` runner (e.g. from `@yuai-design/source-ts`, `@yuai-design/bridge`, or a custom browser source adapter).
 */
export function hydrateRoot(rootEl, vm, resolveStep, { onRoute } = {}) {
  const unbind = bindEvents(rootEl, async (userEvent) => {
    const firstBatch = JSON.parse(vm.dispatch(JSON.stringify(userEvent)));
    const result = resolveStep ? await resolveStep(vm, firstBatch) : firstBatch;
    applyPatches(rootEl, result.patches || []);
    if (onRoute && result.routes) {
      for (const r of result.routes) {
        onRoute(r);
      }
    }
  });

  return {
    applyBatch(batch) {
      applyPatches(rootEl, batch.patches || []);
    },
    snapshot: () => vm.snapshot(),
    destroy() {
      unbind();
      vm.free();
    },
  };
}

/**
 * Hydrate a browser root element directly from a `yuai-wire/v1` `HandoffEnvelope`
 * (compatible with `@yuai-design/bridge`'s `readHandoffEnvelope` + `createBridgeResolver`).
 *
 * Strips the leading 32-byte HMAC-SHA256 tag from `envelope.snapshot` (when present),
 * fetches `envelope.bundle_url`, restores the local client VM via `restoreVm(bundleBytes, snapBytes)`,
 * and wires the Source Bridge resolver into `hydrateRoot`.
 */
export async function hydrateFromHandoff(
  rootEl,
  envelope,
  {
    restoreVm,
    resolveStep,
    onRoute,
    fetchImpl = globalThis.fetch,
    headers = {},
    stripMac = true,
  } = {}
) {
  let env = envelope;
  if (typeof env === "string") {
    env = JSON.parse(env);
  } else if (!env) {
    const doc = rootEl?.ownerDocument || globalThis.document;
    const el = doc?.querySelector?.('script[type="application/yuai-handoff+json"]');
    if (!el || !el.textContent) {
      throw new Error('Missing <script type="application/yuai-handoff+json"> envelope');
    }
    env = JSON.parse(el.textContent);
  }
  if (typeof restoreVm !== "function") {
    throw new TypeError("hydrateFromHandoff requires a restoreVm(bundleBytes, snapBytes) function");
  }

  const bundleRes = await fetchImpl(env.bundle_url, { headers });
  if (!bundleRes.ok) {
    throw new Error(`Failed to fetch Yuai bundle ${env.bundle_url}: HTTP ${bundleRes.status}`);
  }
  const bundleBytes = new Uint8Array(await bundleRes.arrayBuffer());
  const rawSnap = decodeBase64Bytes(env.snapshot);
  const snapBytes = stripMac && rawSnap.length > 32 ? rawSnap.subarray(32) : rawSnap;

  const vm = await restoreVm(bundleBytes, snapBytes, env);
  const stepResolver =
    resolveStep ||
    (env.bridge_url
      ? createDefaultBridgeResolver(env.bridge_url, { fetchImpl, headers })
      : undefined);

  return hydrateRoot(rootEl, vm, stepResolver, { onRoute });
}
