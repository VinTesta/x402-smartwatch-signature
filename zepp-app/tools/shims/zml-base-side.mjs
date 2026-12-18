// Substituto do @zeppos/zml/base-side para rodar o Side Service no Node (tools/x402-check.mjs).
// settingsLib guarda em memória; BaseSideService devolve as opções (o teste chama onRequest).
const store = globalThis.__zeppSettings || (globalThis.__zeppSettings = new Map())

export const settingsLib = {
  getItem: (key) => (store.has(key) ? store.get(key) : undefined),
  setItem: (key, value) => store.set(key, value),
}

export function BaseSideService(options) {
  return options
}
