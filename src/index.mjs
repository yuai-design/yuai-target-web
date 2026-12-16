export { createDomNode, applyPatches, bindEvents } from "./dom.mjs";
export {
  readHandoffEnvelope,
  decodeSnapshotBytes,
  batchToBridgeRequests,
  createBridgeResolver,
  connectBridgeStream,
} from "./bridge.mjs";

import { applyPatches, bindEvents } from "./dom.mjs";
import {
  readHandoffEnvelope,
  decodeSnapshotBytes,
  createBridgeResolver,
} from "./bridge.mjs";

/**
 * Hydrate an SSR-rendered Yuai root element in the browser using a `YuaiVm` instance
 * and a `resolveStep` runner (e.g. from `@yuai-design/source-ts` or a custom browser source adapter).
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
 * End-to-end SSR -> Client VM hydration using a `yuai-wire/v1` `<script type="application/yuai-handoff+json">` envelope.
 * `restoreVm(bundleBytes, snapshotBytes)` should return a restored `YuaiVm` instance.
 */
export async function hydrateFromHandoff(
  rootEl,
  { restoreVm, doc = globalThis.document, fetchImpl = globalThis.fetch, headers = {}, onRoute } = {}
) {
  const envelope = readHandoffEnvelope(doc);
  if (!envelope) {
    throw new Error("Missing <script type=\"application/yuai-handoff+json\"> envelope");
  }
  const bundleRes = await fetchImpl(envelope.bundle_url, { headers });
  if (!bundleRes.ok) {
    throw new Error(`Failed to fetch Yuai bundle ${envelope.bundle_url}: HTTP ${bundleRes.status}`);
  }
  const bundleBytes = new Uint8Array(await bundleRes.arrayBuffer());
  const snapBytes = decodeSnapshotBytes(envelope.snapshot);
  const vm = await restoreVm(bundleBytes, snapBytes);
  const resolveStep = createBridgeResolver(envelope.bridge_url, { fetchImpl, headers });
  return hydrateRoot(rootEl, vm, resolveStep, { onRoute });
}
