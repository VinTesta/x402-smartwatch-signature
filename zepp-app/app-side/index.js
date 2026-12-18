// Side Service (roda dentro do app Zepp no celular).
// Papel: transporte. Lista as cobranças da carteira e entrega ao servidor o pagamento que o
// RELÓGIO montou e assinou (x402: header PAYMENT-SIGNATURE). O celular não decide nada: não
// conhece o que é válido, só repassa. Desde 2026-12-17 o celular também não conhece a chave: ela é
// gerada e guardada no relógio (utils/wallet.js), e o endereço chega aqui só como parâmetro da busca.
import { BaseSideService, settingsLib } from '@zeppos/zml/base-side'
import { DEFAULT_SERVER_URL, SETTINGS_KEY_URL, LEGACY_SETTINGS_KEY_PRIVATE_KEY, INVOICE_PATH, paymentPath, METHODS } from '../shared/config.js'
import { jsonToBase64, base64ToJson } from '../shared/base64.js'

const HTTP_TIMEOUT_MS = 60000

function serverUrl() {
  const fromSettings = settingsLib.getItem(SETTINGS_KEY_URL)
  const url = ((fromSettings && String(fromSettings).trim()) || DEFAULT_SERVER_URL).replace(/\/+$/, '')
  // O fetch do iOS rejeita URL sem esquema ("URL incompatível"): assume https.
  if (url && !/^https?:\/\//i.test(url)) return 'https://' + url
  return url
}

function parseBody(body) {
  if (typeof body !== 'string') return body
  try {
    return JSON.parse(body)
  } catch (e) {
    return body
  }
}

function errorMessage(e) {
  return String((e && e.message) || e)
}

// Header da resposta sem depender da caixa do nome (cada plataforma devolve de um jeito).
function findHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return null
  const wanted = name.toLowerCase()
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === wanted) {
      const value = headers[key]
      return Array.isArray(value) ? value[0] : value
    }
  }
  return null
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const ID_RE = /^0x[0-9a-fA-F]{64}$/

// Só os campos que o relógio usa (mensagem BLE menor).
function compactInvoice(inv) {
  return {
    id: inv.id,
    payer: inv.payer,
    description: inv.description,
    expiresAt: inv.expiresAt,
    display: inv.display,
    paymentRequirements: inv.paymentRequirements,
  }
}

// GET <servidor>/invoice?payer=..&status=pending&limit=..
// -> { ok, status, ms, serverNow, invoices } ou { ok: false, error }
async function listInvoices(params) {
  const base = serverUrl()
  if (!base) return { ok: false, error: 'URL do servidor não configurada (Settings App)' }
  const payer = params && params.payer
  if (!ADDRESS_RE.test(String(payer))) return { ok: false, error: 'payer inválido: esperado endereço 0x + 40 hex' }
  const limit = Math.max(1, Math.min(50, Number(params.limit) || 5))

  const url = base + INVOICE_PATH + '?payer=' + payer + '&status=pending&limit=' + limit
  console.log('[side] GET ' + url)
  const t0 = Date.now()
  const res = await fetch({ url, method: 'GET', headers: { Accept: 'application/json' }, timeout: HTTP_TIMEOUT_MS })
  const ms = Date.now() - t0
  const body = parseBody(res.body)
  console.log('[side] /invoice HTTP ' + res.status + ' em ' + ms + ' ms')

  if (res.status < 200 || res.status >= 300 || !body || !Array.isArray(body.invoices)) {
    return { ok: false, status: res.status, ms, error: (body && body.message) || 'HTTP ' + res.status }
  }
  // payer e server voltam para o relógio mostrar QUAL carteira e QUAL servidor foram consultados
  // (diagnóstico: chave errada no Settings App = lista vazia sem erro nenhum).
  return {
    ok: true,
    status: res.status,
    ms,
    serverNow: body.now,
    payer: String(payer).toLowerCase(),
    server: base.replace(/^https?:\/\//i, ''),
    invoices: body.invoices.map(compactInvoice),
  }
}

// POST <servidor>/invoice/{id}/payment com PAYMENT-SIGNATURE = base64(JSON do PaymentPayload).
// O payload vem pronto e assinado do relógio; aqui só se codifica e envia.
// -> { ok: true, httpStatus, ms, body, paymentResponse } (ok = o servidor respondeu; quem
//    interpreta 200/402/409 é o relógio) ou { ok: false, error } (falha de transporte)
async function payInvoice(params) {
  const base = serverUrl()
  if (!base) return { ok: false, error: 'URL do servidor não configurada (Settings App)' }
  if (!params || !ID_RE.test(String(params.id))) return { ok: false, error: 'id da cobrança inválido' }
  if (!params.paymentPayload || typeof params.paymentPayload !== 'object') return { ok: false, error: 'paymentPayload ausente' }

  const url = base + paymentPath(params.id)
  const header = jsonToBase64(params.paymentPayload)
  console.log('[side] POST ' + url + ' (PAYMENT-SIGNATURE com ' + header.length + ' caracteres)')
  const t0 = Date.now()
  const res = await fetch({
    url,
    method: 'POST',
    headers: { 'PAYMENT-SIGNATURE': header, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
    timeout: HTTP_TIMEOUT_MS,
  })
  const ms = Date.now() - t0
  const body = parseBody(res.body)
  let paymentResponse = null
  const raw = findHeader(res.headers, 'PAYMENT-RESPONSE')
  if (raw) {
    try {
      paymentResponse = base64ToJson(raw)
    } catch (e) {
      console.log('[side] PAYMENT-RESPONSE ilegível: ' + errorMessage(e))
    }
  }
  console.log('[side] pagamento HTTP ' + res.status + ' em ' + ms + ' ms: ' + JSON.stringify(body))
  return { ok: true, httpStatus: res.status, ms, body, paymentResponse }
}

function respondAsync(promise, res, label) {
  promise
    .then((out) => res(null, out))
    .catch((e) => {
      console.log('[side] erro em ' + label + ': ' + errorMessage(e))
      res(null, { ok: false, error: 'fetch falhou: ' + errorMessage(e) })
    })
}

AppSideService(
  BaseSideService({
    onInit() {
      // Apaga a chave de teste que versões anteriores guardavam no celular (se ainda houver).
      if (settingsLib.getItem(LEGACY_SETTINGS_KEY_PRIVATE_KEY)) {
        settingsLib.setItem(LEGACY_SETTINGS_KEY_PRIVATE_KEY, '')
        console.log('[side] chave antiga apagada do settingsStorage do celular')
      }
      console.log('[side] init, servidor = ' + (serverUrl() || '(não configurado)'))
    },

    onRequest(req, res) {
      switch (req.method) {
        case METHODS.LIST_INVOICES:
          return respondAsync(listInvoices(req.params), res, METHODS.LIST_INVOICES)

        case METHODS.PAY_INVOICE:
          return respondAsync(payInvoice(req.params), res, METHODS.PAY_INVOICE)

        default:
          res(null, { ok: false, error: 'método desconhecido: ' + req.method })
      }
    },

    onSettingsChange({ key }) {
      console.log('[side] settings alterado: ' + key)
    },

    onRun() {},
    onDestroy() {},
  })
)
