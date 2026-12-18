// Chamadas nativas do @zos/crypto com migalha e lista de bloqueio (2026-12-17).
//
// Algumas chamadas do @zos/crypto reiniciam o Bip 6 (ver docs/fase-1-resultados-e-limitacoes.md):
// try/catch não adianta. Antes de cada chamada nativa o rótulo dela vai para um arquivo; depois,
// o arquivo é limpo. Se o relógio reiniciar no meio, a próxima abertura do app acha o rótulo, o
// põe na lista de bloqueio e a chamada não é mais feita (o fluxo recusa com uma mensagem clara).
//
// Só duas chamadas nativas passam por aqui:
//   createCrypto(AES_CBC).createChiper()  gerador de chaves do firmware, usado como fonte de
//                                         aleatoriedade (já funcionou no aparelho em 2026-11-19)
//   encryptKey(data)                      AES com a chave do módulo PUF do firmware; candidata a
//                                         proteger a chave da carteira em repouso (a testar)
import * as zc from '@zos/crypto'
import { readFileSync, writeFileSync } from '@zos/fs'

const CRUMB = 'native_crumb.txt'
const BLOCKED = 'native_blocked.json'

function readText(path) {
  try {
    const s = readFileSync({ path, options: { encoding: 'utf8' } })
    return typeof s === 'string' ? s : ''
  } catch (e) {
    return ''
  }
}

function writeText(path, text) {
  try {
    writeFileSync({ path, data: text, options: { encoding: 'utf8' } })
    return true
  } catch (e) {
    return false
  }
}

let blockedList = null

export function blocked() {
  if (!blockedList) {
    try {
      blockedList = JSON.parse(readText(BLOCKED) || '[]')
    } catch (e) {
      blockedList = []
    }
  }
  return blockedList
}

export function isBlocked(label) {
  return blocked().indexOf(label) >= 0
}

/**
 * Chamar ao abrir o app. Se houver migalha, a última chamada nativa reiniciou o relógio:
 * bloqueia o rótulo e devolve-o (ou null).
 */
export function recoverNativeCrash() {
  const label = readText(CRUMB)
  if (!label) return null
  writeText(CRUMB, '')
  if (!isBlocked(label)) {
    blockedList.push(label)
    writeText(BLOCKED, JSON.stringify(blockedList))
  }
  return label
}

/** Executa fn (uma chamada nativa) com a migalha gravada antes e apagada depois. */
export function nat(label, fn) {
  if (isBlocked(label)) throw new Error('chamada bloqueada (reiniciou o relógio antes): ' + label)
  writeText(CRUMB, label)
  try {
    return fn()
  } finally {
    writeText(CRUMB, '')
  }
}

/** Bytes de um ArrayBuffer/TypedArray (cópia) ou null. */
export function toBytes(v) {
  if (v instanceof ArrayBuffer) return new Uint8Array(v.slice(0))
  if (v && ArrayBuffer.isView(v)) return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))
  return null
}

/** Descreve um valor devolvido pelo nativo sem expor o conteúdo (para logs e tela). */
export function shape(x) {
  if (x === undefined) return 'undefined'
  if (x === null) return 'null'
  if (x instanceof ArrayBuffer) return 'ArrayBuffer(' + x.byteLength + ')'
  if (ArrayBuffer.isView(x)) return 'TypedArray(' + x.byteLength + ')'
  return typeof x
}

/**
 * 16 bytes do gerador de chaves AES do firmware (~300 ms no Bip 6). Mesma chamada da Fase 1:
 * createCrypto(AES_CBC, { key_bit_length: 128, key_encrypt: 0 }).createChiper().private_key
 * @returns {Uint8Array}
 */
export function firmwareKeygen16() {
  return nat('createChiper', () => {
    const inst = zc.createCrypto(zc.alg.AES_CBC, { key_bit_length: 128, key_encrypt: 0 })
    if (!inst) throw new Error('createCrypto(AES_CBC) devolveu ' + shape(inst))
    const k = inst.createChiper()
    const bytes = k && toBytes(k.private_key)
    if (!bytes || bytes.length < 16) throw new Error('createChiper devolveu ' + shape(k && k.private_key))
    const len = k.private_key_length
    return typeof len === 'number' && len >= 16 && len <= bytes.length ? bytes.slice(0, len) : bytes
  })
}

// Formatos de entrada tentados no encryptKey, em ordem.
//   'u8' (Uint8Array): REINICIOU o Bip 6 (fw 4.6.0.3) em 2026-12-17, no teste do botão "Gerar chave"
//        (a migalha era a mesma para as 4 chamadas do teste: não se sabe em qual). Fica fora da lista
//        de vez, sem depender do native_blocked.json (uma reinstalação pode apagar o /data do app).
//   'ab' (ArrayBuffer): no 2º teste (2026-12-17, versão com u8 desligado) o relógio reiniciou de novo
//        na mesma etapa do teste do encryptKey.
//   number[]: não entra; reiniciou o relógio nas outras operações do @zos/crypto (2026-11-19).
// Decisão (2026-12-17): o encryptKey não é mais chamado no fluxo. A lista vazia faz o teste falhar
// sem tocar no nativo, e a chave é guardada sem cifra no arquivo do app.
export const ENCRYPTKEY_KNOWN_CRASH = ['u8', 'ab']
export const ENCRYPTKEY_FORMATS = []

/** Primeiro formato do encryptKey que ainda não derrubou o relógio, ou null. */
export function encryptKeyFormat() {
  for (const f of ENCRYPTKEY_FORMATS) {
    if (!blocked().some((l) => l.indexOf('encryptKey.' + f) === 0)) return f
  }
  return null
}

/**
 * encryptKey do firmware (AES com a chave PUF). Entrada com múltiplo de 16 bytes.
 * @param {Uint8Array} data
 * @param {'u8'|'ab'} format como o dado é passado ao nativo (Uint8Array ou ArrayBuffer)
 * @returns {Uint8Array|null} null se o nativo devolver undefined/outra coisa
 */
export function encryptKey(data, format) {
  if (typeof zc.encryptKey !== 'function') throw new Error('@zos/crypto sem encryptKey')
  if (!(data instanceof Uint8Array) || data.length === 0 || data.length % 16) throw new Error('encryptKey: múltiplo de 16 bytes')
  if (ENCRYPTKEY_FORMATS.indexOf(format) < 0) throw new Error('encryptKey: formato inválido ' + format)
  const arg = format === 'ab' ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data
  // Rótulo com formato e tamanho: a migalha diz qual chamada reiniciou o relógio.
  return nat('encryptKey.' + format + ':' + data.length + 'B', () => toBytes(zc.encryptKey(arg)))
}
