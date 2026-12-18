// Configuração compartilhada entre relógio (page/) e celular (app-side/, setting/).

// URL base do invoice-server. Pode ser sobrescrita no Settings App
// (app Zepp > este app > Configurações). Ex.: https://<projeto>.vercel.app
export const DEFAULT_SERVER_URL = 'https://smartwatch-x402-events.vercel.app'

// Chaves do settingsStorage (Settings App <-> Side Service).
export const SETTINGS_KEY_URL = 'serverUrl'
// Onde a versão anterior guardava a chave de teste no celular. Desde 2026-12-17 a chave é gerada e
// guardada no relógio; o Side Service apaga este item ao iniciar, caso ainda exista.
export const LEGACY_SETTINGS_KEY_PRIVATE_KEY = 'privateKey'

// Rotas do servidor: GET /invoice?payer=.. (lista) e POST /invoice/{id}/payment (x402).
export const INVOICE_PATH = '/invoice'
export function paymentPath(invoiceId) {
  return INVOICE_PATH + '/' + invoiceId + '/payment'
}

// Domínio EIP-712 FIXO no app: USDT (United States Dollar Testa), ERC-20 de teste com EIP-3009
// implantado pelo projeto na Ethereum Sepolia (contracts/USDT.sol, contracts/deployments/11155111.json).
// O relógio assina sempre com este domínio, nunca com o que vem do celular/servidor (canal não
// confiável). Trocar de token = mudar aqui E em invoice-server/lib/token.js, e recompilar o app.
export const EIP712_DOMAIN = {
  name: 'United States Dollar Testa',
  version: '1',
  chainId: '11155111',
  verifyingContract: '0xaD7F53169D4462b03a4Eab55CD65085921259961',
}

// Token do domínio acima. As casas decimais da tela vêm DAQUI, nunca do celular (um celular
// malicioso poderia mandar decimals = 12 para 1 USDT aparecer como 0.000001).
export const TOKEN = { symbol: 'USDT', decimals: 6 }

// x402 v2, esquema "exact" em EVM (EIP-3009). A rede (CAIP-2) tem de bater com o chainId acima.
export const X402_VERSION = 2
export const X402_SCHEME = 'exact'
export const X402_NETWORK = 'eip155:' + EIP712_DOMAIN.chainId

// Política de gasto do relógio: cobranças fora disso são recusadas antes de aparecer.
export const POLICY = {
  maxAmount: '1000000', // 1 USDT (6 casas), por cobrança
  // Janela da autorização (validBefore = agora + maxTimeoutSeconds). Precisa cobrir a assinatura
  // (~21 s no Bip 6), o envio e a liquidação; muito longa deixa a autorização viva à toa.
  minTimeoutSeconds: 60,
  maxTimeoutSeconds: 600,
}

// Quantas cobranças pendentes buscar por vez (memória do relógio e tamanho da mensagem BLE).
export const LIST_LIMIT = 5

// Métodos da mensageria relógio <-> Side Service (ZML request/response).
// Não existe método para chave ou endereço: a carteira vive no relógio (utils/wallet.js).
export const METHODS = {
  LIST_INVOICES: 'invoices.list', // params: { payer, limit } -> GET /invoice?payer=..&status=pending
  PAY_INVOICE: 'invoice.pay', // params: { id, paymentPayload } -> POST /invoice/{id}/payment
}
