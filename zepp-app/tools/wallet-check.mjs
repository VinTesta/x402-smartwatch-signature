// Teste no Node da carteira gerada e guardada no relógio (utils/wallet.js e utils/native.js),
// com @zos/fs e @zos/crypto simulados (tools/shims/). Confere, contra o viem:
//   - a chave derivada da entropia fica em 0 < d < n e o endereço calculado no relógio é o do viem;
//   - o teste do encryptKey aceita um AES determinístico, recusa undefined e identidade, e só marca
//     "estável" depois de duas execuções com a mesma saída;
//   - com encryptKey estável, o arquivo não contém a chave em claro e só este "aparelho" a decifra;
//   - sem encryptKey estável, a guarda é marcada "none";
//   - a migalha bloqueia uma chamada nativa que "reiniciou" o relógio;
//   - uma assinatura feita com a chave gerada é aceita como do endereço (EIP-712, viem).
//
// Uso (na raiz do repositório):  node zepp-app/tools/wallet-check.mjs
import { createRequire, registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import crypto from 'node:crypto'

process.removeAllListeners('warning')
const here = path.dirname(fileURLToPath(import.meta.url))
const APP = path.resolve(here, '..')
const appRequire = createRequire(path.join(APP, 'package.json'))
const srvRequire = createRequire(path.join(APP, '../invoice-server/package.json'))

registerHooks({
  resolve(specifier, context, next) {
    const shim = { '@zos/fs': 'zos-fs.mjs', '@zos/crypto': 'zos-crypto.mjs' }[specifier]
    if (shim) return { url: pathToFileURL(path.join(here, 'shims', shim)).href, shortCircuit: true }
    if (specifier === 'js-sha3' && context.parentURL && !context.parentURL.includes('/tools/shims/')) {
      return { url: pathToFileURL(path.join(here, 'shims/js-sha3.mjs')).href, shortCircuit: true }
    }
    return next(specifier, context)
  },
})

const wallet = await import(pathToFileURL(path.join(APP, 'utils/wallet.js')).href)
const native = await import(pathToFileURL(path.join(APP, 'utils/native.js')).href)
const { authorizationDigest } = await import(pathToFileURL(path.join(APP, 'shared/eip712.js')).href)
const config = await import(pathToFileURL(path.join(APP, 'shared/config.js')).href)
const EC = appRequire('elliptic/lib/elliptic/ec/index.js')
const { privateKeyToAccount } = srvRequire('viem/accounts')
const { recoverTypedDataAddress } = srvRequire('viem')
const files = globalThis.__zosFiles
const ec = new EC('secp256k1')

let failures = 0
function check(cond, label, detail) {
  if (!cond) {
    failures++
    console.error('FALHA: ' + label + (detail !== undefined ? ' ' + JSON.stringify(detail).slice(0, 400) : ''))
  }
  return cond
}
const reset = () => {
  files.clear()
  globalThis.__encryptKeyMode = undefined
  globalThis.__puf = crypto.randomBytes(16)
}

// ---- 1. derivação --------------------------------------------------------------------------
const N = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'
check(!wallet.inRange(N) && !wallet.inRange('0'.repeat(64)) && wallet.inRange('0'.repeat(63) + '1'), '1: intervalo 0 < d < n')
check(wallet.inRange(N.slice(0, 63) + '0') && !wallet.inRange('f'.repeat(64)), '1: n-1 aceito, 2^256-1 recusado')
const pool = wallet.ascii('teste')
check(wallet.deriveKey(pool) === wallet.deriveKey(pool.slice()), '1: derivação determinística')
check(wallet.deriveKey(pool) !== wallet.deriveKey(pool.concat([0])), '1: um byte a mais muda a chave')
let okAddr = 0
for (let i = 0; i < 20; i++) {
  const d = crypto.randomBytes(32).toString('hex')
  if (!wallet.inRange(d)) continue
  if (wallet.addressOf(ec, d) === privateKeyToAccount('0x' + d).address.toLowerCase()) okAddr++
}
check(okAddr >= 19, '1: endereço calculado como no relógio = viem', okAddr)
console.log('1. derivação no intervalo da curva e endereço igual ao do viem (' + okAddr + ' chaves)')

// ---- 1b. fluxo do aparelho: encryptKey desligado (reiniciou o Bip 6 em 2026-12-17) -------------
reset()
let calls = 0
const realEk = globalThis.__encryptKeyMode
globalThis.__encryptKeyMode = 'undefined'
const off = wallet.probeEncryptKey()
check(!off.ok && off.format === null && /desativado/.test(off.reason), '1b: teste falha sem formato disponível', off)
check(wallet.createKey(null, { useEncryptKey: off.ok }).protection === 'none', '1b: chave sem cifra')
globalThis.__encryptKeyMode = realEk
console.log('1b. no aparelho o encryptKey está desligado: a chave é gerada e guardada sem cifra, sem chamada nativa')
// Daqui em diante, o caminho cifrado é testado como se um formato fosse seguro (para manter o código
// pronto caso um firmware futuro corrija o encryptKey).
native.ENCRYPTKEY_FORMATS.push('ab')

// ---- 2. teste do encryptKey -----------------------------------------------------------------
reset()
let r = wallet.probeEncryptKey()
check(r.ok && r.deterministic && r.distinctInputs && r.len32 && r.blocksIndependent && !r.stable, '2: 1ª execução ok, ainda não estável', r)
r = wallet.probeEncryptKey()
check(r.ok && r.sameAsPrevious === true && r.stable, '2: 2ª execução igual -> estável', r)
check(!JSON.stringify(JSON.parse(files.get(wallet.PROBE_FILE))).match(/[0-9a-f]{32}/), '2: arquivo do teste sem saídas completas')
globalThis.__puf = crypto.randomBytes(16) // "outro aparelho" ou segredo que mudou
r = wallet.probeEncryptKey()
check(r.ok && r.sameAsPrevious === false && !r.stable, '2: saída diferente da anterior -> não estável', r)
reset()
globalThis.__encryptKeyMode = 'undefined'
r = wallet.probeEncryptKey()
check(!r.ok && r.shape16 === 'null', '2: encryptKey undefined -> falha', r)
reset()
globalThis.__encryptKeyMode = 'identity'
r = wallet.probeEncryptKey()
check(!r.ok && r.differsFromInput === false, '2: encryptKey identidade -> falha', r)
console.log('2. teste do encryptKey: aceita AES determinístico em duas execuções; recusa undefined, identidade e segredo que muda')

// ---- 3. carteira cifrada --------------------------------------------------------------------
reset()
wallet.probeEncryptKey()
wallet.probeEncryptKey()
globalThis.__keygenCalls = 0
const gen = wallet.createKey()
check(gen.protection === 'encryptKey' && globalThis.__keygenCalls === wallet.ENTROPY_CALLS, '3: chave cifrada, ' + wallet.ENTROPY_CALLS + ' chamadas ao gerador', gen)
const key = wallet.unlockKey()
const stored = files.get(wallet.WALLET_FILE)
check(/^[0-9a-f]{64}$/.test(key) && wallet.inRange(key), '3: chave decifrada válida')
check(!stored.includes(key) && !JSON.parse(stored).key, '3: arquivo não contém a chave em claro')
const address = wallet.finishWallet(ec)
check(address === privateKeyToAccount('0x' + key).address.toLowerCase(), '3: endereço gravado = viem')
check(wallet.walletInfo().address === address && wallet.walletInfo().gen.addressMs >= 0, '3: walletInfo sem a chave', wallet.walletInfo())
check(!JSON.stringify(wallet.walletInfo()).includes(key), '3: walletInfo não expõe a chave')
let threw = null
try {
  wallet.createKey()
} catch (e) {
  threw = e.message
}
check(/já existe/.test(String(threw)), '3: não sobrescreve carteira existente')

// Assinatura EIP-712 com a chave gerada, recuperada pelo viem.
const message = {
  from: address,
  to: '0x' + '11'.repeat(20),
  value: '10000',
  validAfter: '0',
  validBefore: String(Math.floor(Date.now() / 1000) + 120),
  nonce: '0x' + crypto.randomBytes(32).toString('hex'),
}
const { digest } = authorizationDigest(message)
const sig = ec.keyFromPrivate(key, 'hex').sign(digest, { canonical: true })
const signature = '0x' + sig.r.toString(16, 64) + sig.s.toString(16, 64) + (27 + sig.recoveryParam).toString(16)
const recovered = await recoverTypedDataAddress({
  domain: { ...config.EIP712_DOMAIN, chainId: Number(config.EIP712_DOMAIN.chainId) },
  types: {
    TransferWithAuthorization: [
      { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
    ],
  },
  primaryType: 'TransferWithAuthorization',
  message: { ...message, value: BigInt(message.value), validAfter: 0n, validBefore: BigInt(message.validBefore) },
  signature,
})
check(recovered.toLowerCase() === address, '3: assinatura com a chave gerada recupera o endereço (viem)')

// Outro aparelho (segredo PUF diferente) não decifra o arquivo copiado.
globalThis.__puf = crypto.randomBytes(16)
threw = null
try {
  wallet.unlockKey()
} catch (e) {
  threw = e.message
}
check(/não confere/.test(String(threw)), '3: arquivo copiado para outro aparelho não decifra', threw)
console.log('3. carteira cifrada com encryptKey: sem chave em claro, endereço = viem, assinatura recuperável, não decifra em outro aparelho')

// ---- 4. sem encryptKey estável ----------------------------------------------------------------
reset()
const gen2 = wallet.createKey()
check(gen2.protection === 'none' && wallet.walletInfo().protection === 'none', '4: sem teste estável -> guarda "none"')
check(wallet.unlockKey() === JSON.parse(files.get(wallet.WALLET_FILE)).key, '4: chave em claro, marcada como tal')
console.log('4. sem encryptKey estável a chave fica em claro no arquivo do app e a guarda é marcada "none"')

// ---- 4b. opção explícita (botão "Gerar chave": teste no mesmo toque) e carteira que não decifra ------
reset()
const gen3 = wallet.createKey(null, { useEncryptKey: wallet.probeEncryptKey().ok })
check(gen3.protection === 'encryptKey', '4b: teste ok no mesmo toque -> cifrada', gen3)
globalThis.__puf = crypto.randomBytes(16) // segredo mudou depois de um reinício
threw = null
try { wallet.unlockKey() } catch (e) { threw = e.message }
check(/não confere/.test(String(threw)), '4b: segredo mudou -> não decifra')
check(wallet.archiveWallet() && !wallet.walletInfo() && files.get('wallet.broken.json'), '4b: carteira arquivada em wallet.broken.json')
check(wallet.createKey(null, { useEncryptKey: false }).protection === 'none', '4b: gera outra depois de arquivar')
console.log('4b. teste do encryptKey no mesmo toque decide a cifra; carteira que não decifra é arquivada e outra é gerada')

// ---- 5. migalha de chamada nativa ---------------------------------------------------------------
reset()
files.set('native_crumb.txt', 'encryptKey.ab:16B') // como se o relógio tivesse reiniciado dentro da chamada
check(native.recoverNativeCrash() === 'encryptKey.ab:16B' && native.isBlocked('encryptKey.ab:16B'), '5: migalha vira bloqueio')
const pr = wallet.probeEncryptKey()
check(!pr.ok && pr.format === null && /desativado/.test(pr.reason), '5: formato bloqueado -> teste falha sem chamar o nativo', pr)
check(wallet.createKey(null, { useEncryptKey: pr.ok }).protection === 'none', '5: e a chave segue sem cifra')
check(files.get('native_crumb.txt') === '', '5: migalha limpa depois da chamada')
console.log('5. chamada nativa que "reiniciou" o relógio fica bloqueada')

console.log(failures ? `\n${failures} FALHA(S)` : '\nTUDO OK')
process.exit(failures ? 1 : 0)
