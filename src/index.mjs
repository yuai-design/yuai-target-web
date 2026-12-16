export { createDomNode, applyPatches, bindEvents } from "./dom.mjs";

import { applyPatches, bindEvents } from "./dom.mjs";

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
