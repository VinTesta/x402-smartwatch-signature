// x402 v2 ("exact", EIP-3009) do lado do relógio: conferência da cobrança, montagem da
// autorização e do PaymentPayload. Funções puras, sem BigInt (QuickJS do Bip 6) e sem
// dependências: rodam no relógio, no celular e no Node (testes).
//
// Tudo que vem do celular é tratado como não confiável. O que garante o pagamento certo é:
//   1. o relógio recusa cobrança fora do domínio fixo, da rede fixa ou da política de gasto;
//   2. o relógio mostra valor e destinatário ANTES de assinar, a partir dos MESMOS campos que
//      entram na assinatura (paymentRequirements), nunca de um texto à parte;
//   3. o nonce da autorização é o id da cobrança: o servidor amarra o pagamento à cobrança e o
//      contrato do token (EIP-3009) impede usar o mesmo nonce duas vezes.
import { EIP712_DOMAIN, X402_VERSION, X402_SCHEME, X402_NETWORK } from './config.js'

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/
const UINT_RE = /^[0-9]+$/

export function isAddress(value) {
  return typeof value === 'string' && ADDRESS_RE.test(value)
}

export function sameAddress(a, b) {
  return isAddress(a) && isAddress(b) && a.toLowerCase() === b.toLowerCase()
}

/** Compara inteiros decimais em string sem BigInt: -1 (a < b), 0, 1. */
export function compareUint(a, b) {
  const x = String(a).replace(/^0+/, '')
  const y = String(b).replace(/^0+/, '')
  if (x.length !== y.length) return x.length < y.length ? -1 : 1
  if (x === y) return 0
  return x < y ? -1 : 1
}

/**
 * Confere uma cobrança recebida do celular antes de mostrar ou assinar.
 * @param {object} invoice item de GET /invoice ({ id, payer, paymentRequirements, ... })
 * @param {string} ownAddress endereço da carteira do relógio
 * @param {{ maxAmount: string, minTimeoutSeconds: number, maxTimeoutSeconds: number }} policy
 * @returns {string|null} motivo da recusa, ou null se pode ser assinada
 */
export function checkInvoice(invoice, ownAddress, policy) {
  if (!invoice || typeof invoice !== 'object') return 'cobrança em formato inesperado'
  if (!BYTES32_RE.test(String(invoice.id))) return 'id inválido (esperado bytes32)'
  if (!sameAddress(invoice.payer, ownAddress)) return 'cobrança de outra carteira'
  const r = invoice.paymentRequirements
  if (!r || typeof r !== 'object') return 'sem requisitos de pagamento'
  if (r.scheme !== X402_SCHEME) return 'esquema não suportado: ' + r.scheme
  if (r.network !== X402_NETWORK) return 'rede diferente da fixa: ' + r.network
  if (!sameAddress(r.asset, EIP712_DOMAIN.verifyingContract)) return 'token diferente do fixo no app'
  if (!r.extra || r.extra.name !== EIP712_DOMAIN.name || String(r.extra.version) !== EIP712_DOMAIN.version) {
    return 'domínio EIP-712 diferente do fixo'
  }
  if (!isAddress(r.payTo)) return 'destinatário inválido'
  if (!UINT_RE.test(String(r.amount)) || compareUint(r.amount, '0') <= 0) return 'valor inválido'
  if (compareUint(r.amount, policy.maxAmount) > 0) return 'valor acima do limite do relógio'
  const t = Number(r.maxTimeoutSeconds)
  if (!(Math.floor(t) === t && t >= policy.minTimeoutSeconds && t <= policy.maxTimeoutSeconds)) {
    return 'janela de validade fora do intervalo'
  }
  return null
}

/**
 * Autorização EIP-3009 (TransferWithAuthorization) desta cobrança, como o cliente oficial do x402:
 * validAfter "0" e validBefore = agora + maxTimeoutSeconds. Números em string decimal.
 * Chamar logo antes do hash: validBefore entra na assinatura e conta a partir daqui.
 */
export function buildAuthorization(requirements, invoiceId, from, nowSeconds) {
  return {
    from: String(from).toLowerCase(),
    to: String(requirements.payTo),
    value: String(requirements.amount),
    validAfter: '0',
    validBefore: String(Math.floor(nowSeconds) + Number(requirements.maxTimeoutSeconds)),
    nonce: String(invoiceId).toLowerCase(),
  }
}

/** PaymentPayload v2 (vai em base64 no header PAYMENT-SIGNATURE). */
export function buildPaymentPayload(requirements, authorization, signature) {
  return {
    x402Version: X402_VERSION,
    accepted: {
      scheme: requirements.scheme,
      network: requirements.network,
      asset: requirements.asset,
      amount: String(requirements.amount),
      payTo: requirements.payTo,
      maxTimeoutSeconds: requirements.maxTimeoutSeconds,
      extra: { name: requirements.extra.name, version: requirements.extra.version },
    },
    payload: { authorization: authorization, signature: signature },
  }
}

/** "10000" com 6 casas -> "0.01" (manipulação de string, sem BigInt). */
export function formatUnits(value, decimals) {
  let s = String(value).replace(/^0+/, '') || '0'
  while (s.length <= decimals) s = '0' + s
  const int = s.slice(0, s.length - decimals)
  const frac = s.slice(s.length - decimals).replace(/0+$/, '')
  return frac ? int + '.' + frac : int
}
