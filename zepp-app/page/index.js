import * as hmUI from '@zos/ui'
import { log as Logger } from '@zos/utils'
import {
  setPageBrightTime,
  resetPageBrightTime,
  pauseDropWristScreenOff,
  resetDropWristScreenOff,
} from '@zos/display'
import { BasePage } from '@zeppos/zml/base-page'
import { TITLE, STATUS, BODY, buttonStyle } from 'zosLoader:./index.[pf].layout.js'
// Submódulos do elliptic importados direto: a raiz (elliptic.js) faz require('../package.json'),
// que o Rollup do Zeus não consegue empacotar (sem @rollup/plugin-json).
import EC from 'elliptic/lib/elliptic/ec/index.js'
import ecUtils from 'elliptic/lib/elliptic/utils.js'
import { keccak256 } from 'js-sha3'
import BN from 'bn.js'
import { METHODS, EIP712_DOMAIN, POLICY, LIST_LIMIT, TOKEN } from '../shared/config.js'
import { checkInvoice, buildAuthorization, buildPaymentPayload, sameAddress, formatUnits } from '../shared/x402.js'
import * as crumbs from '../utils/crumbs.js'

const logger = Logger.getLogger('invoice')

// Pausa entre as etapas da assinatura: devolve o controle ao sistema (repinta a tela, atende
// o watchdog) antes da próxima etapa pesada. Não fatia uma etapa por dentro (isso exigiria
// mexer no elliptic), só separa uma etapa da outra.
const YIELD_MS = 50

// Montar a curva (~14 s) e assinar (~22 s) bloqueiam o app no Bip 6. Sem manter a tela acesa ela
// apaga pelo tempo normal e o app, ocupado, não consegue reacendê-la: parece travado/morto.
// Duração finita: se o reset falhar, a tela volta ao normal sozinha depois desse tempo.
const SCREEN_ON_MS = 120000

// Pagamento = BLE + celular + servidor + facilitator + blockchain: mais que os 60 s padrão do ZML.
const PAY_TIMEOUT_MS = 90000

// Diferença de hora relógio × servidor que merece aviso: validBefore sai do relógio do Bip 6.
const CLOCK_SKEW_WARN_S = 30

// Curva secp256k1 montada UMA vez por sessão do app (cálculo único), logo depois de buscar as
// cobranças, e reaproveitada em todas as assinaturas. Só contém dados públicos (parâmetros da
// curva e tabelas de múltiplos de G): reaproveitar não reduz a segurança. Chave e nonce k
// nunca são guardados aqui.
let curve = null
let curveMs = null // tempo que levou para montar (para os relatórios)

Page(
  BasePage({
    state: {
      address: null, // carteira do relógio (endereço vindo do celular, fase de teste)
      server: null, // servidor consultado (host), para diagnóstico
      invoices: [], // cobranças pendentes que passaram na conferência (checkInvoice)
      rejected: [], // { id, reason } das que o relógio recusou
      index: 0, // cobrança na tela
      clockSkew: null, // relógio - servidor, em segundos
      busy: false,
      statusWidget: null,
      bodyWidget: null,
      crashed: null, // migalha da assinatura que derrubou o relógio, se houver
    },

    onInit() {
      // Se o relógio reiniciou no meio da assinatura, a migalha diz em qual etapa.
      this.state.crashed = crumbs.recoverFromCrash()
      if (this.state.crashed) logger.log('[crash] assinatura anterior reiniciou o relógio: ' + JSON.stringify(this.state.crashed))
    },

    build() {
      hmUI.createWidget(hmUI.widget.TEXT, TITLE)

      hmUI.createWidget(
        hmUI.widget.BUTTON,
        Object.assign(buttonStyle(0, 'Buscar cobranças'), { click_func: () => this.fetchInvoices() })
      )
      hmUI.createWidget(
        hmUI.widget.BUTTON,
        Object.assign(buttonStyle(1, 'Próxima'), { click_func: () => this.nextInvoice() })
      )
      hmUI.createWidget(
        hmUI.widget.BUTTON,
        Object.assign(buttonStyle(2, 'Pagar', 'sign'), { click_func: () => this.onPay() })
      )

      this.state.statusWidget = hmUI.createWidget(hmUI.widget.TEXT, STATUS)
      this.state.bodyWidget = hmUI.createWidget(hmUI.widget.TEXT, BODY)

      const c = this.state.crashed
      if (c) {
        this.setStatus('Reinício na etapa: ' + c.step)
        this.setBody(
          [
            '— a última assinatura reiniciou o relógio —',
            'Etapa em andamento: ' + c.step,
            'Começou em: ' + (c.startedAt ? new Date(c.startedAt).toISOString() : '?'),
            '',
            'Etapas concluídas antes (ms):',
          ].concat((c.done || []).map((d) => '  ' + d.step + ': ' + d.ms))
        )
      }
    },

    setStatus(text) {
      this.state.statusWidget.setProperty(hmUI.prop.TEXT, text)
    },

    setBody(lines) {
      this.state.bodyWidget.setProperty(hmUI.prop.TEXT, lines.join('\n'))
    },

    // Mostra a cobrança selecionada (e as recusadas, se houver).
    showCurrent() {
      const list = this.state.invoices
      let lines
      if (!list.length) {
        lines = [
          'Nenhuma cobrança pendente.',
          '',
          'Carteira consultada:',
          String(this.state.address),
          'Servidor: ' + String(this.state.server || '?'),
          '',
          'Se a cobrança existe, confira no app Zepp (Configurações deste app) se a chave é a da carteira certa.',
        ]
      } else {
        lines = formatInvoice(list[this.state.index], this.state.index, list.length)
      }
      if (this.state.rejected.length) {
        lines = lines.concat(['', '— ' + this.state.rejected.length + ' recusada(s) pelo relógio —'])
        lines = lines.concat(this.state.rejected.map((r) => shortHex(r.id) + ': ' + r.reason))
      }
      this.setBody(lines)
    },

    // Botão "Buscar cobranças":
    //   1) address.get: endereço da carteira (derivado da chave no celular; a chave não vem)
    //   2) invoices.list → GET <servidor>/invoice?payer=<endereço>&status=pending
    //   3) confere cada cobrança (domínio, rede, política); mostra a 1ª e monta a curva uma vez
    fetchInvoices() {
      if (this.state.busy) return
      this.state.busy = true
      this.setStatus('Buscando endereço da carteira...')
      const t0 = Date.now()

      this.request({ method: METHODS.GET_ADDRESS })
        .then((res) => {
          if (!res || !res.ok) throw new Error((res && res.error) || 'sem resposta do celular')
          if (!/^0x[0-9a-f]{40}$/.test(String(res.address))) throw new Error('o celular não enviou um endereço válido')
          this.state.address = res.address
          this.setStatus('Buscando cobranças...')
          return this.request({ method: METHODS.LIST_INVOICES, params: { payer: res.address, limit: LIST_LIMIT } })
        })
        .then((res) => {
          if (!res || !res.ok) throw new Error((res && res.error) || 'sem resposta do celular')
          const accepted = []
          const rejected = []
          for (const inv of res.invoices || []) {
            const reason = checkInvoice(inv, this.state.address, POLICY)
            if (reason) rejected.push({ id: inv && inv.id, reason })
            else accepted.push(inv)
          }
          rejected.forEach((r) => logger.log('[invoice] recusada ' + r.id + ': ' + r.reason))
          this.state.invoices = accepted
          this.state.rejected = rejected
          this.state.server = res.server || null
          this.state.index = 0
          this.state.clockSkew = typeof res.serverNow === 'number' ? Math.floor(Date.now() / 1000) - res.serverNow : null
          this.showCurrent()

          const fetchMs = Date.now() - t0
          let status = accepted.length + ' pendente(s) p/ ' + shortHex(this.state.address) + ' em ' + fetchMs + ' ms'
          if (rejected.length) status += ' · ' + rejected.length + ' recusada(s)'
          if (this.state.clockSkew !== null && Math.abs(this.state.clockSkew) > CLOCK_SKEW_WARN_S) {
            status += ' · ATENÇÃO: relógio ' + this.state.clockSkew + ' s fora da hora do servidor'
          }
          if (!accepted.length || curve) {
            this.setStatus(status + (curve ? '. Curva já pronta.' : ''))
            return
          }
          // Cálculo único da curva (~14 s no Bip 6). Bloqueia o app: tela acesa e migalha.
          this.setStatus(status + '. Preparando a curva (~15 s), não toque no relógio...')
          return new Promise((resolve) => setTimeout(resolve, YIELD_MS)).then(() => {
            this.keepScreenOn()
            crumbs.beginStep('0 new EC (após buscar cobranças)', [])
            const t = Date.now()
            curve = new EC('secp256k1')
            curveMs = Date.now() - t
            this.releaseScreen()
            crumbs.clearTrace()
            logger.log('[curve] montada em ' + curveMs + ' ms')
            this.setStatus(status + '. Curva pronta em ' + curveMs + ' ms.')
          })
        })
        .catch((err) => {
          logger.log('[invoice] erro: ' + String((err && err.message) || err))
          this.setStatus('Falha: ' + String((err && err.message) || err))
        })
        .then(() => {
          this.state.busy = false
        })
    },

    // Botão "Próxima": passa para a próxima cobrança da lista.
    nextInvoice() {
      if (this.state.busy || this.state.invoices.length < 2) return
      this.state.index = (this.state.index + 1) % this.state.invoices.length
      this.showCurrent()
      this.setStatus('Cobrança ' + (this.state.index + 1) + ' de ' + this.state.invoices.length)
    },

    // Pede ao Side Service a chave privada salva no Settings App e o endereço derivado dela
    // NO CELULAR (o getPublic no relógio levou ~20 s e às vezes reiniciou o aparelho).
    // FASE DE TESTE: na versão final a chave nasce no relógio e o celular não a conhece.
    // @returns {Promise<{privateKey: string, address: string}>} ambos em hex com "0x"
    requestPrivateKey() {
      return this.request({ method: METHODS.GET_PRIVATE_KEY }).then((res) => {
        if (!res || !res.ok) throw new Error((res && res.error) || 'sem resposta do celular')
        if (!/^0x[0-9a-f]{40}$/.test(String(res.address))) {
          throw new Error('o celular não enviou um endereço válido')
        }
        return { privateKey: res.privateKey, address: res.address }
      })
    },

    // Mantém a tela acesa enquanto o app fica bloqueado em cálculo. Chamadas nativas novas:
    // migalha antes de cada uma (se reiniciar o relógio, a próxima abertura mostra qual foi)
    // e try/catch. Duração finita como segurança.
    keepScreenOn() {
      crumbs.beginStep('display.setPageBrightTime', [])
      try {
        logger.log('[display] setPageBrightTime => ' + setPageBrightTime({ brightTime: SCREEN_ON_MS }))
      } catch (e) {
        logger.log('[display] setPageBrightTime erro: ' + String((e && e.message) || e))
      }
      crumbs.beginStep('display.pauseDropWristScreenOff', [])
      try {
        logger.log('[display] pauseDropWristScreenOff => ' + pauseDropWristScreenOff({ duration: SCREEN_ON_MS }))
      } catch (e) {
        logger.log('[display] pauseDropWristScreenOff erro: ' + String((e && e.message) || e))
      }
    },

    // Volta o comportamento normal da tela.
    releaseScreen() {
      crumbs.beginStep('display.resetPageBrightTime', [])
      try {
        resetPageBrightTime()
      } catch (e) {
        logger.log('[display] resetPageBrightTime erro: ' + String((e && e.message) || e))
      }
      crumbs.beginStep('display.resetDropWristScreenOff', [])
      try {
        resetDropWristScreenOff()
      } catch (e) {
        logger.log('[display] resetDropWristScreenOff erro: ' + String((e && e.message) || e))
      }
    },

    // Botão "Pagar": guarda de estado em volta de signAndPay().
    onPay() {
      if (this.state.busy) return
      const invoice = this.state.invoices[this.state.index]
      if (!invoice) {
        this.setStatus('Busque as cobranças primeiro.')
        return
      }
      if (invoice.paid) {
        this.setStatus('Esta cobrança já foi paga. Toque em "Buscar cobranças".')
        return
      }
      this.state.busy = true
      this.setStatus('Assinando...')
      this.keepScreenOn()

      Promise.resolve()
        .then(() => this.signAndPay(invoice))
        .then((result) => {
          logger.log('[pay] resultado: ' + JSON.stringify(result))
          const p = result && result.payment
          if (p && p.ok && p.httpStatus === 200) invoice.paid = true
          this.setStatus('Assinado em ' + (result ? result.signMs : '?') + ' ms · ' + paymentSummary(p))
        })
        .catch((err) => {
          logger.log('[pay] erro: ' + String((err && err.message) || err))
          this.setStatus('Falha: ' + String((err && err.message) || err))
        })
        .then(() => {
          this.releaseScreen()
          // Chegou aqui sem reiniciar (sucesso ou erro JS): a migalha não é mais necessária.
          crumbs.clearTrace()
          this.state.busy = false
        })
    },

    /**
     * Paga uma cobrança por x402: monta a autorização EIP-3009 (TransferWithAuthorization) a
     * partir dos requisitos conferidos, assina em EIP-712 com ECDSA secp256k1 (RFC 6979, s baixo)
     * e envia ao servidor (POST /invoice/{id}/payment, header PAYMENT-SIGNATURE).
     *
     * Etapas 2–4 iguais às da Fase 2 (E22). Muda a origem da message (montada aqui, com
     * nonce = id da cobrança e validBefore = agora + maxTimeoutSeconds) e o envio (etapa 5).
     *
     * Cada etapa grava uma migalha antes de começar (se o relógio reiniciar, a próxima abertura
     * mostra onde parou), atualiza o status e faz uma pausa curta para devolver o controle ao
     * sistema antes do cálculo pesado.
     *
     * @param {object} invoice item de GET /invoice já conferido por checkInvoice()
     * @returns {Promise<object>} assinatura (r, s, v), digest, autorização, tempos e resposta do servidor
     */
    async signAndPay(invoice) {
      const done = [] // etapas concluídas: { step, ms }
      const tStart = Date.now()
      let t

      // ---- etapa 1: chave (BLE até o celular) ---------------------------------------------
      crumbs.beginStep('1 chave', done)
      this.setStatus('1/5 Pedindo a chave...')
      t = Date.now()
      // O endereço vem do celular, que não é confiável. Se ele mentir, a assinatura continua
      // sendo da chave do relógio e o contrato recusa o from errado: no máximo nega serviço.
      const { privateKey, address } = await this.requestPrivateKey()
      done.push({ step: '1 chave', ms: Date.now() - t })

      // A carteira não pode ter mudado desde a busca; a cobrança é conferida de novo (barato).
      if (!sameAddress(address, this.state.address)) throw new Error('a carteira mudou desde a busca: busque de novo')
      const refusal = checkInvoice(invoice, address, POLICY)
      if (refusal) throw new Error('cobrança recusada: ' + refusal)
      const requirements = invoice.paymentRequirements

      // Autorização EIP-3009 desta cobrança: from = esta carteira, to/value dos requisitos
      // conferidos (os mesmos mostrados na tela), nonce = id da cobrança, validBefore = agora +
      // janela. validBefore entra no hash: a janela começa a contar aqui.
      const signedAt = Math.floor(Date.now() / 1000)
      const message = buildAuthorization(requirements, invoice.id, address, signedAt)
      const nonceHex = message.nonce.slice(2)
      if (!/^[0-9a-f]{64}$/.test(nonceHex)) throw new Error('nonce inválido (esperado bytes32)')

      // ---- etapa 2: hash EIP-712 (keccak + bn.js) -----------------------------------------
      crumbs.beginStep('2 hash EIP-712', done)
      this.setStatus('2/5 Hash EIP-712...')
      await new Promise((resolve) => setTimeout(resolve, YIELD_MS))
      t = Date.now()
      // domainSeparator = keccak256(abi.encode(typeHash, keccak(name), keccak(version), chainId, verifyingContract))
      // Cada campo ABI ocupa 32 bytes (64 hex). uint256 vem de string decimal via bn.js (sem BigInt).
      const domainSeparator = keccak256(
        ecUtils.toArray(
          keccak256('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)') +
            keccak256(EIP712_DOMAIN.name) +
            keccak256(EIP712_DOMAIN.version) +
            new BN(EIP712_DOMAIN.chainId, 10).toString(16, 64) +
            EIP712_DOMAIN.verifyingContract.slice(2).toLowerCase().padStart(64, '0'),
          'hex'
        )
      )
      // hashStruct(message) = keccak256(abi.encode(typeHash, from, to, value, validAfter, validBefore, nonce))
      const structHash = keccak256(
        ecUtils.toArray(
          keccak256(
            'TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)'
          ) +
            String(message.from).slice(2).toLowerCase().padStart(64, '0') +
            String(message.to).slice(2).toLowerCase().padStart(64, '0') +
            new BN(String(message.value), 10).toString(16, 64) +
            new BN(String(message.validAfter), 10).toString(16, 64) +
            new BN(String(message.validBefore), 10).toString(16, 64) +
            nonceHex,
          'hex'
        )
      )
      // digest = keccak256(0x1901 || domainSeparator || hashStruct)
      const digest = keccak256(ecUtils.toArray('1901' + domainSeparator + structHash, 'hex'))
      done.push({ step: '2 hash EIP-712', ms: Date.now() - t })

      // ---- etapa 3: curva secp256k1 (cálculo único na sessão) -----------------------------
      // Normalmente já foi montada depois de "Buscar cobranças"; só monta aqui se ainda não houver.
      if (curve) {
        done.push({ step: '3 curva (já pronta, montada em ' + curveMs + ' ms)', ms: 0 })
      } else {
        crumbs.beginStep('3 new EC', done)
        this.setStatus('3/5 Preparando a curva...')
        await new Promise((resolve) => setTimeout(resolve, YIELD_MS))
        t = Date.now()
        curve = new EC('secp256k1')
        curveMs = Date.now() - t
        done.push({ step: '3 new EC', ms: curveMs })
      }
      const ec = curve

      // ---- etapa 4: assinatura ECDSA (RFC 6979, s baixo, v = 27 + recoveryParam) ------------
      crumbs.beginStep('4 sign', done)
      this.setStatus('4/5 Assinando...')
      await new Promise((resolve) => setTimeout(resolve, YIELD_MS))
      t = Date.now()
      const key = ec.keyFromPrivate(privateKey.slice(2), 'hex')
      const sig = key.sign(digest, { canonical: true })
      const r = sig.r.toString(16, 64)
      const s = sig.s.toString(16, 64)
      const v = 27 + sig.recoveryParam
      const signature = '0x' + r + s + v.toString(16)
      done.push({ step: '4 sign', ms: Date.now() - t })
      logger.log('[sign] assinatura: ' + signature + ' tempos: ' + JSON.stringify(done))

      const result = {
        signature,
        r: '0x' + r,
        s: '0x' + s,
        v,
        digest: '0x' + digest,
        domainSeparator: '0x' + domainSeparator,
        structHash: '0x' + structHash,
        address,
        authorization: message,
        signedAt,
        steps: done,
        signMs: Date.now() - tStart, // até a assinatura pronta (sem o envio)
        payment: null, // preenchido na etapa 5
        windowLeftS: null, // segundos que sobravam até validBefore quando a resposta chegou
        totalMs: null,
      }

      // Mostra a assinatura já, antes do envio (se o envio falhar, ela continua na tela).
      const signatureLines = ['— assinatura EIP-712 —', 'v: ' + v, 'r: ' + result.r, 's: ' + result.s, 'digest: ' + result.digest]
      this.setBody(signatureLines.concat(['', 'Enviando o pagamento...', ''], formatInvoice(invoice, 0, 1)))

      // ---- etapa 5: pagamento x402 (Side Service → POST /invoice/{id}/payment) ---------------
      // O celular só codifica (base64) e repassa: o payload sai pronto e assinado daqui.
      crumbs.beginStep('5 pagamento', done)
      this.setStatus('5/5 Enviando o pagamento...')
      t = Date.now()
      try {
        const res = await this.request(
          { method: METHODS.PAY_INVOICE, params: { id: invoice.id, paymentPayload: buildPaymentPayload(requirements, message, signature) } },
          { timeout: PAY_TIMEOUT_MS }
        )
        if (!res || !res.ok) throw new Error((res && res.error) || 'sem resposta do celular')
        result.payment = {
          ok: true,
          httpStatus: res.httpStatus,
          body: res.body,
          paymentResponse: res.paymentResponse,
          httpMs: res.ms, // celular ↔ servidor (inclui /verify e /settle)
        }
      } catch (e) {
        result.payment = { ok: false, error: String((e && e.message) || e) }
      }
      done.push({ step: '5 pagamento', ms: Date.now() - t })
      result.totalMs = Date.now() - tStart
      result.windowLeftS = Number(message.validBefore) - Math.floor(Date.now() / 1000)
      logger.log('[pay] ' + JSON.stringify(result.payment))

      this.setBody(
        paymentLines(result.payment)
          .concat(['', 'janela restante: ' + result.windowLeftS + ' s', ''], signatureLines, ['', 'tempo por etapa (ms):'])
          .concat(done.map((d) => '  ' + d.step + ': ' + d.ms))
          .concat(['  assinatura: ' + result.signMs, '  total: ' + result.totalMs, ''], formatInvoice(invoice, 0, 1))
      )

      return result
    },
  })
)

// ---------------------------------------------------------------------------
// Formatação para a tela (sem BigInt: valores são strings decimais)
// ---------------------------------------------------------------------------

function shortHex(hex) {
  const s = String(hex)
  return s.length > 14 ? s.slice(0, 8) + '…' + s.slice(-4) : s
}

// Valor e destinatário saem dos paymentRequirements: os MESMOS campos que entram na assinatura.
// O destinatário aparece inteiro (abreviado dá margem a endereço falso parecido).
function formatInvoice(invoice, index, total) {
  const r = invoice.paymentRequirements
  return [
    'Cobrança ' + (index + 1) + ' de ' + total + (invoice.paid ? ' (PAGA)' : ''),
    'Valor: ' + formatUnits(r.amount, TOKEN.decimals) + ' ' + TOKEN.symbol,
    'Para:',
    String(r.payTo),
    '',
    'Descrição (texto do lojista):',
    invoice.description || '(sem descrição)',
    '',
    'Vence: ' + String(invoice.expiresAt || '?').replace('T', ' ').replace(/\.\d+Z$/, 'Z'),
    'Id: ' + shortHex(invoice.id),
    'Janela da assinatura: ' + r.maxTimeoutSeconds + ' s',
    'Rede: ' + r.network + ' · ' + r.extra.name + ' v' + r.extra.version,
    'Contrato: ' + r.asset,
  ]
}

function paymentSummary(p) {
  if (!p) return '?'
  if (!p.ok) return 'não enviado (' + p.error + ')'
  const b = p.body || {}
  if (p.httpStatus === 200) return 'PAGA ✓'
  return 'HTTP ' + p.httpStatus + ' ' + (b.error || '')
}

function paymentLines(p) {
  const lines = ['— pagamento —']
  if (!p.ok) return lines.concat(['NÃO ENVIADO: ' + p.error])
  const b = p.body || {}
  if (p.httpStatus === 200) {
    const tx = (p.paymentResponse && p.paymentResponse.transaction) || b.transaction
    const via = b.invoice && b.invoice.payment ? b.invoice.payment.via : '?'
    lines.push('PAGA ✓', 'tx: ' + tx, 'liquidada via ' + via)
  } else if (p.httpStatus === 402) {
    lines.push('RECUSADA (402): ' + b.error, b.message || '')
    const checks = b.checks || {}
    for (const name of Object.keys(checks)) lines.push('  ' + (checks[name] ? '✓ ' : '✗ ') + name)
  } else {
    const labels = { 404: 'NÃO ENCONTRADA', 409: 'NÃO PAGA', 410: 'VENCIDA', 502: 'FACILITATOR FORA DO AR' }
    lines.push((labels[p.httpStatus] || 'ERRO') + ' (' + p.httpStatus + '): ' + (b.error || ''), b.message || '')
  }
  lines.push('HTTP celular↔servidor: ' + p.httpMs + ' ms')
  return lines
}
