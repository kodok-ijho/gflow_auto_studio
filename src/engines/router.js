import { DomainError } from "../domain/errors.js";

export function createEngineRouter({ adapters = [] }) {
  const byId = new Map();
  for (const adapter of adapters) {
    byId.set(adapter.id, adapter);
  }

  function getAdapter(engineId) {
    const adapter = byId.get(engineId);
    if (!adapter) {
      throw new DomainError("ENGINE_UNAVAILABLE", `Engine adapter '${engineId}' is not registered.`, 503);
    }
    return adapter;
  }

  return {
    listEngineIds() {
      return [...byId.keys()];
    },
    getAdapter,
    async discoverAll() {
      const result = {};
      for (const [id, adapter] of byId.entries()) {
        result[id] = await adapter.discover();
      }
      return result;
    },
    async capabilities(binding) {
      return getAdapter(binding.engine).capabilities(binding);
    },
    async sessionStatus(binding) {
      return getAdapter(binding.engine).sessionStatus(binding);
    },
    async quote(snapshot) {
      return getAdapter(snapshot.binding.engine).quote(snapshot);
    }
  };
}
