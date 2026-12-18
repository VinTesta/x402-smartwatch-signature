// @zos/crypto simulado (tools/wallet-check.mjs).
//   createChiper(): 16 bytes aleatórios (como o gerador do firmware)
//   encryptKey():   AES-128-ECB com uma "chave PUF" do aparelho simulado (globalThis.__puf), ou o
//                   comportamento escolhido em globalThis.__encryptKeyMode ('undefined', 'identity')
import crypto from 'node:crypto'

export const alg = { AES_CBC: 1 }
globalThis.__puf = globalThis.__puf || crypto.randomBytes(16)
globalThis.__keygenCalls = 0

export function createCrypto(id) {
  if (id !== alg.AES_CBC) return undefined
  return {
    createChiper() {
      globalThis.__keygenCalls++
      const b = globalThis.__keygenFixed ? Buffer.alloc(16, 7) : crypto.randomBytes(16)
      return { private_key: new Uint8Array(b).buffer, private_key_length: 16 }
    },
  }
}

export function encryptKey(data) {
  const mode = globalThis.__encryptKeyMode
  if (mode === 'undefined') return undefined
  const input = Buffer.from(data)
  if (mode === 'identity') return new Uint8Array(input).buffer
  const c = crypto.createCipheriv('aes-128-ecb', globalThis.__puf, null)
  c.setAutoPadding(false)
  return new Uint8Array(Buffer.concat([c.update(input), c.final()])).buffer
}
