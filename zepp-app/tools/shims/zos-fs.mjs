// @zos/fs simulado (tools/wallet-check.mjs): arquivos do /data do app num Map em memória.
const files = globalThis.__zosFiles || (globalThis.__zosFiles = new Map())

export function readFileSync({ path }) {
  if (!files.has(path)) throw new Error('ENOENT ' + path)
  return files.get(path)
}

export function writeFileSync({ path, data }) {
  files.set(path, String(data))
}
