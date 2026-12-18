// Carteira gerada e guardada NO RELÓGIO (2026-12-17). Substitui a chave de teste que ficava no
// celular e chegava ao relógio por BLE (key.get).
//
// Geração: o Bip 6 (API_LEVEL 4.2) não tem getRandomValues (só a partir do 5.0). A única fonte de
// aleatoriedade encontrada é o gerador de chaves AES do firmware (createChiper), 16 bytes por
// chamada. A chave privada é derivada combinando ENTROPY_CALLS saídas dele com um hash:
//
//   pool = "x402-watch-wallet/v1" ‖ para i = 0..N-1: ( keygen_i(16 B) ‖ i ‖ Date.now() ‖ Math.random() )
//   seed = keccak256(pool)                      (32 bytes)
//   d    = seed; enquanto d = 0 ou d ≥ n: d = keccak256(seed ‖ contador)
//
// O hash funciona como extrator: se as N saídas somarem pelo menos 256 bits de entropia, d é
// uniforme para fins práticos, mesmo que uma saída isolada seja fraca. Date.now() e Math.random()
// não são confiáveis como fonte; entram só como mistura extra e não substituem o gerador.
//
// Guarda: arquivo wallet.json no /data do mini app (some na desinstalação). Se o encryptKey do
// firmware (AES com a chave do módulo PUF) passou no teste (probeEncryptKey, feito no mesmo toque
// do botão "Gerar chave", logo antes), a chave é guardada cifrada:
//
//   salt (32 B, aleatório)   pad = encryptKey(salt)   ct = d XOR pad   check = keccak256("check" ‖ d)[0..8]
//
// Não há função de decifrar no encryptKey: ele é usado como função pseudoaleatória presa ao
// aparelho (o mesmo salt dá sempre o mesmo pad, e o pad só sai deste relógio). O arquivo copiado
// para outro aparelho não revela a chave. Se o teste não passou, a chave fica em texto claro no
// arquivo do app, e a tela e o artigo dizem isso.
//
// A chave nunca vai para o log, para a tela ou para o celular. Só o endereço sai do relógio.
import { readFileSync, writeFileSync } from '@zos/fs'
import { keccak256 } from 'js-sha3'
import { firmwareKeygen16, encryptKey, encryptKeyFormat, ENCRYPTKEY_FORMATS, shape } from './native.js'

export const WALLET_FILE = 'wallet.json'
export const PROBE_FILE = 'ek_probe.json'
export const ENTROPY_CALLS = 16 // 16 × 16 B = 256 B do gerador do firmware (~5 s)
const DOMAIN_TAG = 'x402-watch-wallet/v1'
const N_HEX = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141' // ordem da secp256k1

// ---------------------------------------------------------------- bytes

export function ascii(s) {
  const out = []
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff)
  return out
}

function u32(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
}

export function toHex(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16)
  return s
}

export function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16)
  return out
}

function xor(a, b) {
  const out = new Uint8Array(a.length)
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i]
  return out
}

function equalBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]
  return d === 0
}

function readJson(path) {
  try {
    const s = readFileSync({ path, options: { encoding: 'utf8' } })
    return typeof s === 'string' && s ? JSON.parse(s) : null
  } catch (e) {
    return null
  }
}

function writeJson(path, obj) {
  writeFileSync({ path, data: JSON.stringify(obj), options: { encoding: 'utf8' } })
  // Confere a gravação: perder a chave aqui é perder a carteira.
  const back = readJson(path)
  if (!back || JSON.stringify(back) !== JSON.stringify(obj)) throw new Error('falha ao gravar ' + path)
}

/** d válido para a secp256k1: 0 < d < n (hex de 64 dígitos compara como número). */
export function inRange(hex) {
  return hex !== '0'.repeat(64) && hex < N_HEX
}

/** Derivação determinística a partir do pool (exportada para os testes no Node). */
export function deriveKey(pool) {
  const seed = keccak256.array(pool)
  let hex = toHex(seed)
  let counter = 1
  while (!inRange(hex)) hex = toHex(keccak256.array(seed.concat(u32(counter++))))
  return hex
}

function checkTag(keyHex) {
  return toHex(keccak256.array(ascii('check').concat(Array.from(fromHex(keyHex))))).slice(0, 16)
}

/** Endereço Ethereum de uma chave: keccak256(X ‖ Y)[12..32]. ~20 s no Bip 6 (getPublic). */
export function addressOf(ec, keyHex) {
  const pub = ec.keyFromPrivate(keyHex, 'hex').getPublic(false, 'hex') // "04" + X + Y
  return '0x' + keccak256(fromHex(pub.slice(2))).slice(-40)
}

// ---------------------------------------------------------------- entropia

/**
 * Junta n saídas do gerador do firmware no pool, com o tempo de cada chamada.
 * @param {number} n
 * @param {(i: number) => void} [onProgress]
 * @returns {{ pool: number[], ms: number, perCallMs: number[] }}
 */
export function collectEntropy(n, onProgress) {
  const pool = ascii(DOMAIN_TAG)
  const perCallMs = []
  const t0 = Date.now()
  for (let i = 0; i < n; i++) {
    if (onProgress) onProgress(i)
    const t = Date.now()
    const kb = firmwareKeygen16()
    perCallMs.push(Date.now() - t)
    const extra = ascii(String(Date.now()) + ':' + String(Math.random()))
    for (let j = 0; j < kb.length; j++) pool.push(kb[j])
    Array.prototype.push.apply(pool, u32(i))
    Array.prototype.push.apply(pool, extra)
  }
  return { pool, ms: Date.now() - t0, perCallMs }
}

// ---------------------------------------------------------------- teste do encryptKey

/**
 * Testa o encryptKey isoladamente (cada chamada com migalha). Critérios:
 *   - devolve 16 bytes para 16 de entrada, diferentes da entrada;
 *   - determinístico (mesma entrada, mesma saída) na sessão;
 *   - entradas diferentes dão saídas diferentes;
 *   - 32 bytes de entrada dão 32 de saída (e se os blocos são independentes, como no ECB);
 *   - a saída da entrada fixa é a mesma da sessão anterior (comparada por hash; rodar de novo
 *     depois de reiniciar o relógio confirma que o segredo do hardware persiste).
 * Grava em ek_probe.json só hashes das saídas, nunca as saídas.
 */
export function probeEncryptKey() {
  const r = { at: new Date().toISOString(), steps: [] }
  // Formato da entrada: o primeiro que ainda não reiniciou o relógio (utils/native.js).
  const fmt = encryptKeyFormat()
  r.format = fmt
  if (!fmt) return finishProbe(r, false, 'encryptKey desativado: reiniciou o relógio (Uint8Array e ArrayBuffer)')
  const step = (name, fn) => {
    console.log('[probe] encryptKey ' + fmt + ' ' + name + '...')
    const t = Date.now()
    const out = fn()
    r.steps.push({ name, ms: Date.now() - t })
    return out
  }
  const fixed = new Uint8Array(16)
  for (let i = 0; i < 16; i++) fixed[i] = i
  const ff = new Uint8Array(16).fill(0xff)
  const dbl = new Uint8Array(32)
  dbl.set(fixed, 0)
  dbl.set(fixed, 16)

  const a1 = step('fixa #1', () => encryptKey(fixed, fmt))
  r.shape16 = a1 ? 'bytes(' + a1.length + ')' : shape(a1)
  if (!a1) return finishProbe(r, false, 'encryptKey devolveu ' + r.shape16)
  const a2 = step('fixa #2', () => encryptKey(fixed, fmt))
  const b = step('0xff', () => encryptKey(ff, fmt))
  const c = step('32 bytes', () => encryptKey(dbl, fmt))

  r.len16 = a1.length === 16
  r.differsFromInput = !equalBytes(a1, fixed)
  r.deterministic = equalBytes(a1, a2)
  r.distinctInputs = !!b && !equalBytes(a1, b)
  r.len32 = !!c && c.length === 32
  r.blocksIndependent = !!c && c.length === 32 && equalBytes(c.subarray(0, 16), c.subarray(16, 32))
  r.firstBlockMatches = !!c && c.length >= 16 && equalBytes(c.subarray(0, 16), a1)
  r.fixedHash = toHex(keccak256.array(Array.from(a1))).slice(0, 16)

  const ok = r.len16 && r.differsFromInput && r.deterministic && r.distinctInputs && r.len32
  return finishProbe(r, ok, ok ? null : 'algum critério falhou')
}

function finishProbe(r, ok, reason) {
  r.ok = !!ok
  if (reason) r.reason = reason
  const prev = readJson(PROBE_FILE) || { runs: [] }
  const last = prev.runs.length ? prev.runs[prev.runs.length - 1] : null
  r.sameAsPrevious = last && last.fixedHash && r.fixedHash ? last.fixedHash === r.fixedHash : null
  const runs = prev.runs.concat([r]).slice(-10)
  const okRuns = runs.filter((x) => x.ok && x.fixedHash)
  // Estável = pelo menos duas execuções boas e todas com o mesmo hash da saída fixa.
  const stable = okRuns.length >= 2 && okRuns.every((x) => x.fixedHash === okRuns[0].fixedHash)
  writeJson(PROBE_FILE, { runs, stable })
  r.stable = stable
  r.runs = runs.length
  return r
}

export function probeStatus() {
  const p = readJson(PROBE_FILE)
  return p ? { stable: !!p.stable, runs: p.runs.length, last: p.runs[p.runs.length - 1] } : { stable: false, runs: 0, last: null }
}

// ---------------------------------------------------------------- carteira

/** Dados públicos da carteira (sem a chave) ou null. */
export function walletInfo() {
  const w = readJson(WALLET_FILE)
  if (!w) return null
  return { address: w.address || null, protection: w.protection, createdAt: w.createdAt, gen: w.gen || null }
}

/**
 * Etapa 1 da criação: entropia → chave → guarda (cifrada se useEncryptKey).
 * Grava o arquivo ANTES de calcular o endereço: se o getPublic reiniciar o relógio, a chave não
 * se perde e a etapa 2 (finishWallet) é refeita no próximo toque.
 * @param {(i: number) => void} [onProgress]
 * @param {{ useEncryptKey?: boolean, format?: string }} [opts] padrão: o teste do encryptKey está
 *   estável; format = formato aprovado no teste (padrão: o do último teste)
 * @returns {{ protection: string, entropyMs: number, perCallMs: number[] }}
 */
export function createKey(onProgress, opts) {
  if (readJson(WALLET_FILE)) throw new Error('já existe uma carteira neste relógio')
  const useEncryptKey = opts && typeof opts.useEncryptKey === 'boolean' ? opts.useEncryptKey : probeStatus().stable
  const ent = collectEntropy(ENTROPY_CALLS, onProgress)
  const keyHex = deriveKey(ent.pool)
  const record = {
    v: 1,
    createdAt: new Date().toISOString(),
    address: null,
    check: checkTag(keyHex),
    gen: { source: 'createChiper×' + ENTROPY_CALLS + '+keccak256', entropyMs: ent.ms, perCallMs: ent.perCallMs },
  }
  if (useEncryptKey) {
    const salt = fromHex(toHex(keccak256.array(ascii('salt').concat(ent.pool))))
    const last = probeStatus().last
    const fmt = (opts && opts.format) || (last && last.format) || ENCRYPTKEY_FORMATS[0]
    if (!fmt) throw new Error('encryptKey desativado neste firmware')
    const pad = encryptKey(salt, fmt)
    const pad2 = encryptKey(salt, fmt)
    if (!pad || pad.length !== 32 || !equalBytes(pad, pad2)) throw new Error('encryptKey instável ao cifrar a chave')
    record.protection = 'encryptKey'
    record.ekFormat = fmt
    record.salt = toHex(salt)
    record.ct = toHex(xor(fromHex(keyHex), pad))
  } else {
    record.protection = 'none'
    record.key = keyHex
  }
  writeJson(WALLET_FILE, record)
  return { protection: record.protection, entropyMs: ent.ms, perCallMs: ent.perCallMs }
}

/**
 * Tira de uso uma carteira que não decifra mais (ex.: o segredo do encryptKey mudou depois de um
 * reinício) ou que o usuário pediu para trocar. O conteúdo vai para `path` (padrão
 * wallet.broken.json) e wallet.json fica vazio. Nada é apagado.
 * @param {string} [path]
 */
export function archiveWallet(path) {
  const w = readJson(WALLET_FILE)
  if (!w) return false
  writeFileSync({ path: path || 'wallet.broken.json', data: JSON.stringify(w), options: { encoding: 'utf8' } })
  writeFileSync({ path: WALLET_FILE, data: '', options: { encoding: 'utf8' } })
  return true
}

/** Decifra a chave guardada e confere a marca. @returns {string} hex de 64 dígitos */
export function unlockKey() {
  const w = readJson(WALLET_FILE)
  if (!w) throw new Error('nenhuma carteira neste relógio: toque em "Gerar chave"')
  let keyHex
  if (w.protection === 'encryptKey') {
    if (!w.ekFormat) throw new Error('carteira cifrada sem formato do encryptKey')
    const pad = encryptKey(fromHex(w.salt), w.ekFormat)
    if (!pad || pad.length !== 32) throw new Error('encryptKey falhou ao decifrar a chave')
    keyHex = toHex(xor(fromHex(w.ct), pad))
  } else {
    keyHex = w.key
  }
  if (!/^[0-9a-f]{64}$/.test(String(keyHex)) || checkTag(keyHex) !== w.check) {
    throw new Error('a chave guardada não confere (o segredo do encryptKey mudou?)')
  }
  return keyHex
}

/** Etapa 2: calcula o endereço no relógio (getPublic) e grava. @returns {string} endereço */
export function finishWallet(ec) {
  const w = readJson(WALLET_FILE)
  if (!w) throw new Error('nenhuma carteira para concluir')
  if (w.address) return w.address
  const t = Date.now()
  const address = addressOf(ec, unlockKey())
  w.address = address
  w.gen = Object.assign({}, w.gen, { addressMs: Date.now() - t })
  writeJson(WALLET_FILE, w)
  return address
}
