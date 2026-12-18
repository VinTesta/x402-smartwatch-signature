// Teste ponta a ponta no Node, SEM o relógio, do fluxo de pagamento x402 da Fase 3:
//
//   signAndPay() REAL (extraído de page/index.js, com elliptic/js-sha3/bn.js do app)
//     -> Side Service REAL (app-side/index.js, com @zeppos/zml simulado e fetch no formato Zepp)
//     -> invoice-server REAL (app NestJS em dist/) com o facilitator OFICIAL do x402 (@x402/evm) local
//        e um token EIP-3009 falso (só a blockchain é simulada).
//
// Confere: a assinatura do relógio é byte a byte a do viem; o payload passa no esquema oficial
// do x402 v2; o servidor e o facilitator aceitam e liquidam; e o que acontece quando o celular
// mente (troca destinatário, valor, rede) ou o relógio está fora de hora.
//
// Uso (na raiz do repositório, com `npm install` feito em zepp-app/ e invoice-server/):
//   node zepp-app/tools/x402-check.mjs [N]
import { createRequire, registerHooks } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Os .js do app são ESM sem "type": "module" no package.json (o Zeus não precisa); o Node avisa
// que reinterpretou. Aviso esperado, silenciado para a saída ficar legível.
process.removeAllListeners('warning')

const here = path.dirname(fileURLToPath(import.meta.url))
const APP = path.resolve(here, '..')
const SERVER = path.resolve(APP, '../invoice-server')
const appRequire = createRequire(path.join(APP, 'package.json'))
const srvRequire = createRequire(path.join(SERVER, 'package.json'))
const N = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a))) || 20
// --sepolia: em vez da blockchain falsa, UM pagamento real na Ethereum Sepolia, com o servidor e o
// facilitator próprio de verdade (precisa do .env da raiz: node --env-file=.env ...).
const SEPOLIA = process.argv.includes('--sepolia')

// ---- módulos do app no Node ---------------------------------------------------------------
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@zeppos/zml/base-side') {
      return { url: pathToFileURL(path.join(here, 'shims/zml-base-side.mjs')).href, shortCircuit: true }
    }
    if (specifier === 'js-sha3' && context.parentURL && !context.parentURL.includes('/tools/shims/')) {
      return { url: pathToFileURL(path.join(here, 'shims/js-sha3.mjs')).href, shortCircuit: true }
    }
    return next(specifier, context)
  },
})

const EC = appRequire('elliptic/lib/elliptic/ec/index.js')
const ecUtils = appRequire('elliptic/lib/elliptic/utils.js')
const { keccak256 } = appRequire('js-sha3')
const BN = appRequire('bn.js')
const config = await import(pathToFileURL(path.join(APP, 'shared/config.js')).href)
const x402 = await import(pathToFileURL(path.join(APP, 'shared/x402.js')).href)
const { authorizationDigest } = await import(pathToFileURL(path.join(APP, 'shared/eip712.js')).href)

const { hashTypedData, recoverTypedDataAddress } = srvRequire('viem')
const { privateKeyToAccount, generatePrivateKey } = srvRequire('viem/accounts')
const { PaymentPayloadV2Schema } = srvRequire('@x402/core/schemas')
const helpers = srvRequire('./test/helpers.js')
const { DOMAIN, TYPES } = srvRequire('./dist/token/token') // servidor compilado (npm run build)

// ---- relógio de verdade para o servidor (o teste mexe no Date.now do "relógio") ------------
const realNow = Date.now.bind(Date)
let srv
if (SEPOLIA) {
  for (const name of ['PAYER_PRIVATE_KEY', 'MERCHANT_API_KEY', 'PAY_TO', 'FACILITATOR_PRIVATE_KEY']) {
    if (!process.env[name]) throw new Error(`--sepolia precisa de ${name} (rode com node --env-file=.env)`)
  }
  const app = await srvRequire('./dist/bootstrap').createNestApp() // app Nest real: facilitator próprio + Sepolia
  await app.listen(0, '127.0.0.1')
  srv = { base: `http://127.0.0.1:${app.getHttpServer().address().port}`, close: () => app.close() }
} else {
  srv = await helpers.startTestServer({ now: () => realNow() })
}
console.log = ((log) => (...args) => (String(args[0]).startsWith('[') ? null : log(...args)))(console.log) // silencia logs internos

// ---- Side Service real --------------------------------------------------------------------
const nodeFetch = globalThis.fetch
// fetch no formato do Side Service do Zepp: fetch({ url, method, headers, body }) -> { status, headers, body }
globalThis.fetch = function (input, init) {
  if (input && typeof input === 'object' && typeof input.url === 'string' && init === undefined && !(input instanceof Request)) {
    const { url, method, headers, body } = input
    return nodeFetch(url, { method, headers, body: method === 'GET' ? undefined : body }).then(async (res) => ({
      status: res.status,
      statusText: res.statusText,
      headers: Object.fromEntries(res.headers.entries()),
      body: await res.text(),
    }))
  }
  return nodeFetch(input, init)
}
let side = null
globalThis.AppSideService = (options) => (side = options)
await import(pathToFileURL(path.join(APP, 'app-side/index.js')).href)
const settings = globalThis.__zeppSettings

// "BLE": serializa ida e volta como a mensageria faz. `tap` deixa um celular malicioso mexer.
let tap = null
function sideRequest(method, params) {
  const req = JSON.parse(JSON.stringify({ method, params }))
  if (tap && tap.request) tap.request(req)
  return new Promise((resolve) =>
    side.onRequest(req, (err, out) => {
      const res = JSON.parse(JSON.stringify(out))
      if (tap && tap.response) tap.response(req, res)
      resolve(res)
    })
  )
}

// ---- código real da página ------------------------------------------------------------------
const pageSrc = fs.readFileSync(path.join(APP, 'page/index.js'), 'utf8')
const start = pageSrc.indexOf('async signAndPay(invoice) {')
const end = pageSrc.indexOf('return result\n    },', start)
if (start < 0 || end < 0) throw new Error('signAndPay() não encontrada em page/index.js')
const body = pageSrc.slice(pageSrc.indexOf('{', start) + 1, end) + 'return result'
const helpersSrc = pageSrc.slice(pageSrc.indexOf('function compactTimings('))
const view = new Function(
  'formatUnits', 'TOKEN', 'logger', 'appendRun',
  helpersSrc + '\nreturn { formatInvoice, paymentLines, paymentSummary, shortHex, compactTimings, logRun }'
)(x402.formatUnits, config.TOKEN, { log() {} }, () => {})
const AsyncFn = Object.getPrototypeOf(async function () {}).constructor
const signAndPay = new AsyncFn(
  'EC', 'ecUtils', 'keccak256', 'BN', 'EIP712_DOMAIN', 'METHODS', 'POLICY', 'logger', 'crumbs', 'YIELD_MS',
  'curve', 'curveMs', 'checkInvoice', 'buildAuthorization', 'buildPaymentPayload', 'sameAddress',
  'formatInvoice', 'paymentLines', 'PAY_TIMEOUT_MS', 'authorizationDigest', 'compactTimings', 'invoice',
  body
)
const crumbs = { beginStep() {}, clearTrace() {} }

function newPage(address) {
  const page = {
    state: { address },
    status: '',
    body: '',
    setStatus(s) {
      page.status = s
    },
    setBody(lines) {
      page.body = lines.join('\n')
    },
    request: (data) => sideRequest(data.method, data.params),
    // No relógio a chave vem de utils/wallet.js (gerada e guardada nele; testada em tools/wallet-check.mjs).
    // Aqui, a carteira de teste do cenário. O celular (Side Service) não participa.
    loadKey: () => Promise.resolve({ privateKey: currentWallet.privateKey, address }),
  }
  return page
}

function runSignAndPay(page, invoice, prebuiltCurve) {
  return signAndPay.call(
    page, EC, ecUtils, keccak256, BN, config.EIP712_DOMAIN, config.METHODS, config.POLICY, { log() {} }, crumbs, 0,
    prebuiltCurve, 1234, x402.checkInvoice, x402.buildAuthorization, x402.buildPaymentPayload, x402.sameAddress,
    view.formatInvoice, view.paymentLines, 90000, authorizationDigest, view.compactTimings, invoice
  )
}

// Mesma busca do botão "Buscar cobranças" (endereço da carteira do relógio -> invoices.list -> checkInvoice).
let currentWallet = null
async function fetchAsWatch() {
  const address = currentWallet.address
  const res = await sideRequest(config.METHODS.LIST_INVOICES, { payer: address, limit: config.LIST_LIMIT })
  if (!res.ok) throw new Error('invoices.list: ' + res.error)
  const accepted = []
  const rejected = []
  for (const inv of res.invoices) {
    const reason = x402.checkInvoice(inv, address, config.POLICY)
    if (reason) rejected.push({ inv, reason })
    else accepted.push(inv)
  }
  return { address, accepted, rejected, serverNow: res.serverNow }
}

// Carteira nova "no relógio" (endereço em minúsculas, como utils/wallet.js grava). O celular só
// recebe a URL do servidor.
function newWalletInSettings(pk = generatePrivateKey()) {
  settings.set(config.SETTINGS_KEY_URL, srv.base)
  const account = privateKeyToAccount(pk)
  currentWallet = { privateKey: pk, address: account.address.toLowerCase() }
  return account
}

async function merchantCreates(payer, extra = {}) {
  const amount = String(1 + Math.floor(Math.random() * 999999))
  const payTo = privateKeyToAccount(generatePrivateKey()).address
  const { res, body: b } = await helpers.createInvoiceVia(srv.base, { payer: payer.address, payTo, amount, description: 'Teste nº ' + amount, ...extra })
  if (res.status !== 201) throw new Error('POST /invoice: ' + JSON.stringify(b))
  return b.invoice
}

let failures = 0
function check(cond, label, detail) {
  if (!cond) {
    failures++
    console.error('FALHA: ' + label + (detail ? ' ' + JSON.stringify(detail).slice(0, 600) : ''))
  }
  return cond
}

// ---- Sepolia: um pagamento real, assinado pelo código do relógio ------------------------------
if (SEPOLIA) {
  const payer = newWalletInSettings(process.env.PAYER_PRIVATE_KEY)
  const { res, body: created } = await helpers.createInvoiceVia(
    srv.base,
    { payer: payer.address, amount: '10000', description: 'Assinado pelo código do relógio (x402-check --sepolia)' },
    process.env.MERCHANT_API_KEY
  )
  if (res.status !== 201) throw new Error('POST /invoice: ' + JSON.stringify(created))
  const { address, accepted } = await fetchAsWatch()
  const invoice = accepted.find((inv) => inv.id === created.invoice.id)
  if (!check(invoice, 'S: cobrança aceita pelo relógio')) process.exit(1)
  const result = await runSignAndPay(newPage(address), invoice, null)
  const a = result.authorization
  const typed = {
    domain: DOMAIN,
    types: TYPES,
    primaryType: 'TransferWithAuthorization',
    message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) },
  }
  const p = result.payment
  check(result.signature === (await payer.signTypedData(typed)), 'S: assinatura do relógio = viem byte a byte')
  check(p.ok && p.httpStatus === 200 && p.paymentResponse && p.paymentResponse.success, 'S: pagamento liquidado (200)', p)
  const tx = p.paymentResponse && p.paymentResponse.transaction
  console.log(`S. pagamento real na Sepolia assinado pelo código do relógio (elliptic, sem BigInt):`)
  console.log(`   cobrança ${invoice.id}`)
  console.log(`   etapas (ms): ${result.steps.map((s) => s.step + '=' + s.ms).join(', ')}`)
  console.log(`   celular↔servidor (verify+settle): ${p.httpMs} ms · janela restante ${result.windowLeftS} s`)
  console.log(`   transação: https://sepolia.etherscan.io/tx/${tx}`)
  await srv.close()
  console.log(failures ? `\n${failures} FALHA(S)` : '\nTUDO OK')
  process.exit(failures ? 1 : 0)
}

// ---- 0. o celular não tem método de chave nem de endereço ---------------------------------------
{
  const r1 = await sideRequest('key.get')
  const r2 = await sideRequest('address.get')
  check(!r1.ok && !r2.ok && !('privateKey' in r1), '0: Side Service sem key.get/address.get', { r1, r2 })
  console.log('0. Side Service não entrega chave nem endereço (métodos removidos)')
}

// ---- A. pagamentos honestos -----------------------------------------------------------------
let okA = 0
let captured = null
for (let i = 0; i < N; i++) {
  const payer = newWalletInSettings()
  const created = await merchantCreates(payer)
  const { address, accepted, rejected } = await fetchAsWatch()
  const invoice = accepted.find((inv) => inv.id === created.id)
  if (!check(invoice && !rejected.length, 'A: cobrança aceita pelo relógio', rejected)) continue

  tap = { request: (req) => req.method === config.METHODS.PAY_INVOICE && (captured = req.params.paymentPayload) }
  const page = newPage(address)
  const result = await runSignAndPay(page, invoice, i % 2 ? new EC('secp256k1') : null)
  tap = null

  const a = result.authorization
  const typed = {
    domain: DOMAIN,
    types: TYPES,
    primaryType: 'TransferWithAuthorization',
    message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) },
  }
  const p = result.payment
  const stored = await srv.store.get(invoice.id)
  const good =
    check(result.digest === hashTypedData(typed), 'A: digest = viem') &&
    check(result.signature === (await payer.signTypedData(typed)), 'A: assinatura = viem byte a byte') &&
    check((await recoverTypedDataAddress({ ...typed, signature: result.signature })) === payer.address, 'A: signatário = pagador') &&
    check(a.nonce === invoice.id && a.validAfter === '0', 'A: nonce = id, validAfter = 0', a) &&
    check(PaymentPayloadV2Schema.safeParse(captured).success, 'A: PaymentPayload v2 oficial', captured) &&
    check(p.ok && p.httpStatus === 200, 'A: servidor respondeu 200', p) &&
    check(p.paymentResponse && p.paymentResponse.success && srv.fakeUsdc.txs.has(p.paymentResponse.transaction), 'A: PAYMENT-RESPONSE com a transação', p) &&
    check(stored.status === 'paid', 'A: cobrança paga no servidor') &&
    check(/PAGA ✓/.test(page.body), 'A: tela mostra PAGA ✓', page.body.slice(0, 200)) &&
    check(result.steps.length === 5, 'A: 5 etapas') &&
    check(p.serverTimings && typeof p.serverTimings.confirmMs === 'number' && typeof p.serverTimings.verifyMs === 'number', 'A: tempos do servidor chegam ao relógio', p.serverTimings) &&
    check(view.logRun(invoice, result).server.submitMs === p.serverTimings.submitMs, 'A: linha [run] com os tempos do servidor')
  if (good) okA++
}
console.log(`A. ${okA}/${N} pagamentos: assinatura do relógio = viem; payload x402 v2 oficial; facilitator oficial aceitou; liquidado`)

// ---- B. o relógio recusa antes de mostrar -----------------------------------------------------
{
  const payer = newWalletInSettings()
  await merchantCreates(payer, { amount: '1000001' }) // acima de POLICY.maxAmount (1 USDT)
  const good = await merchantCreates(payer)
  const lies = [
    ['network', (r) => (r.network = 'eip155:8453'), 'rede'],
    ['asset', (r) => (r.asset = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'), 'token'],
    ['extra.name', (r) => (r.extra = { name: 'USD Coin', version: '2' }), 'domínio'],
    ['maxTimeoutSeconds', (r) => (r.maxTimeoutSeconds = 86400), 'janela'],
    ['payer', null, 'outra carteira'],
  ]
  const { rejected } = await fetchAsWatch()
  check(rejected.length === 1 && /limite/.test(rejected[0].reason), 'B: valor acima do limite recusado', rejected.map((r) => r.reason))
  let okB = 0
  for (const [field, mutate, expected] of lies) {
    tap = {
      response: (req, res) => {
        if (req.method !== config.METHODS.LIST_INVOICES) return
        for (const inv of res.invoices) {
          if (inv.id !== good.id) continue
          if (mutate) mutate(inv.paymentRequirements)
          else inv.payer = privateKeyToAccount(generatePrivateKey()).address
        }
      },
    }
    const r = await fetchAsWatch()
    tap = null
    const hit = r.rejected.find((x) => x.inv.id === good.id)
    if (check(hit && hit.reason.includes(expected), `B: celular mente em ${field} -> recusa`, hit && hit.reason)) okB++
  }
  console.log(`B. relógio recusou valor acima do limite e ${okB}/${lies.length} mentiras do celular (rede, token, domínio, janela, carteira)`)
}

// ---- C. mentiras que só o servidor pega (ou a tela) -------------------------------------------
{
  const payer = newWalletInSettings()
  const attacker = privateKeyToAccount(generatePrivateKey()).address

  // C1: celular troca o destinatário na lista. O relógio MOSTRA o destinatário trocado (a tela é a
  // defesa do usuário) e, se assinar, o servidor recusa: to ≠ payTo da cobrança.
  const inv1 = await merchantCreates(payer)
  tap = { response: (req, res) => req.method === config.METHODS.LIST_INVOICES && res.invoices.forEach((i) => (i.paymentRequirements.payTo = attacker)) }
  let w = await fetchAsWatch()
  tap = null
  const shown = view.formatInvoice(w.accepted.find((i) => i.id === inv1.id), 0, 1).join('\n')
  check(shown.includes(attacker), 'C1: a tela mostra o destinatário que será assinado (o trocado)')
  let r = await runSignAndPay(newPage(w.address), w.accepted.find((i) => i.id === inv1.id), null)
  // O celular trocou o payTo nos requisitos, então o "accepted" também diverge: o servidor recusa
  // já nele (accepted_mismatch) e o check toMatchesPayTo também falha.
  check(
    r.payment.httpStatus === 402 &&
      ['accepted_mismatch', 'recipient_mismatch'].includes(r.payment.body.error) &&
      r.payment.body.checks.toMatchesPayTo === false,
    'C1: servidor recusa (402, destinatário diverge da cobrança)',
    r.payment.body
  )
  check((await srv.store.get(inv1.id)).status === 'pending', 'C1: cobrança continua pendente')

  // C2: celular altera o valor do payload assinado no caminho até o servidor.
  const inv2 = await merchantCreates(payer)
  w = await fetchAsWatch()
  tap = { request: (req) => req.method === config.METHODS.PAY_INVOICE && (req.params.paymentPayload.payload.authorization.value = '1') }
  r = await runSignAndPay(newPage(w.address), w.accepted.find((i) => i.id === inv2.id), null)
  tap = null
  check(r.payment.httpStatus === 402 && r.payment.body.error === 'value_mismatch', 'C2: valor adulterado -> 402', r.payment.body)

  // C3: celular altera validBefore depois da assinatura -> assinatura não confere.
  tap = { request: (req) => req.method === config.METHODS.PAY_INVOICE && (req.params.paymentPayload.payload.authorization.validBefore = String(Math.floor(realNow() / 1000) + 9999)) }
  r = await runSignAndPay(newPage(w.address), w.accepted.find((i) => i.id === inv2.id), null)
  tap = null
  check(r.payment.httpStatus === 402 && r.payment.body.error === 'invalid_signature', 'C3: validBefore adulterado -> 402 invalid_signature', r.payment.body)

  // C4: relógio 200 s atrasado: a janela (120 s) já venceu quando chega ao servidor.
  Date.now = () => realNow() - 200 * 1000 // só o "relógio"; o servidor usa realNow
  r = await runSignAndPay(newPage(w.address), w.accepted.find((i) => i.id === inv2.id), null)
  Date.now = realNow
  check(r.payment.httpStatus === 402 && r.payment.body.error === 'authorization_expired', 'C4: relógio atrasado -> 402 authorization_expired', r.payment.body)

  // C5: depois de tudo isso, a cobrança 2 ainda pode ser paga normalmente.
  r = await runSignAndPay(newPage(w.address), w.accepted.find((i) => i.id === inv2.id), null)
  check(r.payment.httpStatus === 200, 'C5: pagamento honesto depois das tentativas -> 200', r.payment.body)
  // C6: e não paga duas vezes.
  r = await runSignAndPay(newPage(w.address), w.accepted.find((i) => i.id === inv2.id), null)
  check(r.payment.httpStatus === 409 && r.payment.body.error === 'already_paid', 'C6: segunda vez -> 409 already_paid', r.payment.body)
  console.log('C. destinatário trocado (aparece na tela; servidor recusa), valor e validBefore adulterados, relógio atrasado, pagamento duplo: conferidos')
}

await srv.close()
console.log(failures ? `\n${failures} FALHA(S)` : '\nTUDO OK')
process.exit(failures ? 1 : 0)
