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
import { METHODS, POLICY, LIST_LIMIT, TOKEN } from '../shared/config.js'
import { checkInvoice, buildAuthorization, buildPaymentPayload, sameAddress, formatUnits } from '../shared/x402.js'
import { authorizationDigest } from '../shared/eip712.js'
import * as crumbs from '../utils/crumbs.js'
import { recoverNativeCrash } from '../utils/native.js'
import { walletInfo, unlockKey, createKey, finishWallet, archiveWallet, probeEncryptKey, ENTROPY_CALLS } from '../utils/wallet.js'
import { appendRun } from '../utils/runs.js'
import { describe, summary } from '../utils/stats.js'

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

// "Gerar chave" com carteira existente: janela para o 2º toque que troca de carteira.
const RESET_WINDOW_MS = 5000

// "Pagar todas": para depois de tantos pagamentos (coleta repetida) ou na primeira falha.
const PAY_ALL_MAX = 30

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
      address: null, // carteira do relógio (gerada e guardada no próprio relógio: utils/wallet.js)
      server: null, // servidor consultado (host), para diagnóstico
      invoices: [], // cobranças pendentes que passaram na conferência (checkInvoice)
      rejected: [], // { id, reason } das que o relógio recusou
      index: 0, // cobrança na tela
      clockSkew: null, // relógio - servidor, em segundos
      busy: false,
      statusWidget: null,
      bodyWidget: null,
      crashed: null, // migalha da assinatura que derrubou o relógio, se houver
      nativeCrash: null, // chamada nativa (@zos/crypto) que reiniciou o relógio, se houver
    },

    onInit() {
      // Se o relógio reiniciou no meio da assinatura, a migalha diz em qual etapa.
      this.state.crashed = crumbs.recoverFromCrash()
      if (this.state.crashed) logger.log('[crash] assinatura anterior reiniciou o relógio: ' + JSON.stringify(this.state.crashed))
      this.state.nativeCrash = recoverNativeCrash()
      if (this.state.nativeCrash) logger.log('[crash] chamada nativa bloqueada: ' + this.state.nativeCrash)
    },

    build() {
      hmUI.createWidget(hmUI.widget.TEXT, TITLE)

      hmUI.createWidget(
        hmUI.widget.BUTTON,
        Object.assign(buttonStyle(0, 'Buscar cobranças'), { click_func: () => this.fetchInvoices() })
      )
      // "Próxima" removido em 2026-12-17: "Pagar" paga a primeira cobrança aceita e "Pagar todas"
      // percorre a lista inteira.
      hmUI.createWidget(
        hmUI.widget.BUTTON,
        Object.assign(buttonStyle(1, 'Pagar', 'sign'), { click_func: () => this.onPay() })
      )
      hmUI.createWidget(
        hmUI.widget.BUTTON,
        Object.assign(buttonStyle(2, 'Pagar todas', 'sign'), { click_func: () => this.payAll() })
      )
      hmUI.createWidget(
        hmUI.widget.BUTTON,
        Object.assign(buttonStyle(3, 'Gerar chave'), { click_func: () => this.generateKey() })
      )

      this.state.statusWidget = hmUI.createWidget(hmUI.widget.TEXT, STATUS)
      this.state.bodyWidget = hmUI.createWidget(hmUI.widget.TEXT, BODY)

      const w = walletInfo()
      if (!w || !w.address) {
        this.setStatus('Sem carteira: toque em "Gerar chave".')
      } else {
        this.setStatus('Carteira ' + shortHex(w.address) + (w.protection === 'encryptKey' ? ' (cifrada)' : ' (sem cifra)'))
      }
      if (this.state.nativeCrash) this.setStatus('Chamada nativa reiniciou o relógio e foi bloqueada: ' + this.state.nativeCrash)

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
          'Se a cobrança existe, confira se foi criada para este endereço (é o que aparece depois de "Gerar chave").',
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
    //   1) endereço da carteira: lido do arquivo da carteira, no relógio (não vem do celular)
    //   2) invoices.list → GET <servidor>/invoice?payer=<endereço>&status=pending
    //   3) confere cada cobrança (domínio, rede, política); mostra a 1ª e monta a curva uma vez
    // @returns {Promise<number>} quantas cobranças foram aceitas
    fetchInvoices(keepBusy) {
      if (this.state.busy && !keepBusy) return Promise.resolve(0)
      this.state.busy = true
      const t0 = Date.now()
      let acceptedCount = 0

      return Promise.resolve()
        .then(() => {
          const w = walletInfo()
          if (!w || !w.address) throw new Error('sem carteira: toque em "Gerar chave"')
          this.state.address = w.address
          this.setStatus('Buscando cobranças...')
          return this.request({ method: METHODS.LIST_INVOICES, params: { payer: w.address, limit: LIST_LIMIT } })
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
          acceptedCount = accepted.length
          this.state.server = res.server || null
          this.state.index = 0
          this.state.clockSkew = typeof res.serverNow === 'number' ? Math.floor(Date.now() / 1000) - res.serverNow : null
          this.showCurrent()

          const fetchMs = Date.now() - t0
          logger.log('[fetch] ' + JSON.stringify({ ms: fetchMs, accepted: accepted.length, rejected: rejected.length }))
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
          if (!keepBusy) this.state.busy = false
          return acceptedCount
        })
    },

    // Chave da carteira, decifrada AQUI no relógio (utils/wallet.js): gerada no próprio aparelho e
    // guardada no arquivo do app, cifrada com o encryptKey do firmware quando ele passou no teste.
    // O celular nunca recebe nem guarda a chave. O endereço é o gravado junto com a carteira.
    // @returns {Promise<{privateKey: string, address: string}>} ambos em hex com "0x"
    loadKey() {
      const w = walletInfo()
      if (!w || !w.address) return Promise.reject(new Error('sem carteira: toque em "Gerar chave"'))
      return Promise.resolve({ privateKey: '0x' + unlockKey(), address: w.address })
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
          logRun(invoice, result)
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

    // Botão "Gerar chave" (2026-12-17): tudo num toque, com log e migalha em cada etapa.
    //   1) se já há carteira e ela decifra: só mostra o endereço (não gera outra)
    //   2) teste isolado do encryptKey (utils/wallet.js, probeEncryptKey)
    //   3) entropia: ENTROPY_CALLS chamadas ao gerador do firmware + keccak256 -> chave, gravada
    //      (cifrada com encryptKey se o teste passou; em claro, e avisado, se não)
    //   4) curva (fica pronta para os pagamentos) e 5) endereço (getPublic, uma vez só)
    // Se o relógio reiniciar, a próxima abertura mostra a etapa (sign_trace.json) e, se foi uma
    // chamada nativa, ela fica bloqueada (native_crumb.txt). Tocar de novo retoma de onde parou:
    // a chave é gravada antes do cálculo do endereço.
    // Trocar de carteira: com uma carteira válida, o 1º toque só mostra o endereço e arma a troca;
    // um 2º toque em até RESET_WINDOW_MS arquiva a atual (wallet.old-<hora>.json, sem apagar) e gera
    // outra. Evita apagar a carteira com um toque sem querer.
    generateKey() {
      if (this.state.busy) return
      this.state.busy = true
      const resetConfirmed = !!this.state.resetArmedUntil && Date.now() < this.state.resetArmedUntil
      this.state.resetArmedUntil = 0
      this.keepScreenOn()
      const done = []
      const report = { at: new Date().toISOString() }
      const yieldNow = () => new Promise((resolve) => setTimeout(resolve, YIELD_MS))
      const step = (name, status) => {
        crumbs.beginStep('chave: ' + name, done)
        this.setStatus(status)
        logger.log('[keygen] etapa: ' + name)
        return yieldNow()
      }
      const finish = (name, t, extra) => {
        const ms = Date.now() - t
        done.push({ step: name, ms })
        logger.log('[keygen] ' + name + ' em ' + ms + ' ms' + (extra ? ' ' + JSON.stringify(extra) : ''))
        return ms
      }

      Promise.resolve()
        .then(async () => {
          let w = walletInfo()
          let t

          if (w) {
            await step('conferir carteira existente', 'Conferindo a carteira existente...')
            t = Date.now()
            try {
              unlockKey()
              finish('conferir carteira existente', t, { protection: w.protection })
            } catch (e) {
              // Não decifra (ex.: o segredo do encryptKey mudou no reinício): guarda o arquivo e gera outra.
              logger.log('[keygen] carteira existente não decifra: ' + String((e && e.message) || e) + ' -> wallet.broken.json')
              report.previousBroken = String((e && e.message) || e)
              archiveWallet()
              w = null
            }
            if (w && w.address && resetConfirmed) {
              const archived = 'wallet.old-' + Date.now() + '.json'
              archiveWallet(archived)
              logger.log('[keygen] troca pedida: carteira ' + w.address + ' arquivada em ' + archived)
              report.replaced = w.address
              // As cobranças carregadas eram da carteira antiga.
              this.state.invoices = []
              this.state.rejected = []
              this.state.address = null
              w = null
            }
            if (w && w.address) {
              this.state.address = w.address
              report.existing = true
              report.address = w.address
              report.protection = w.protection
              return
            }
          }

          if (!w) {
            await step('teste do encryptKey', 'Testando o encryptKey (chamadas isoladas)...')
            t = Date.now()
            let probe
            try {
              probe = probeEncryptKey()
            } catch (e) {
              // Ex.: o encryptKey reiniciou o relógio antes e ficou bloqueado pela migalha.
              probe = { ok: false, reason: String((e && e.message) || e), shape16: '?' }
            }
            finish('teste do encryptKey', t, probe)
            report.probe = {
              ok: probe.ok,
              reason: probe.reason || null,
              format: probe.format || null,
              shape16: probe.shape16,
              deterministic: probe.deterministic,
              distinctInputs: probe.distinctInputs,
              len32: probe.len32,
              sameAsPrevious: probe.sameAsPrevious,
            }

            await step('entropia e chave', 'Gerando a chave: ' + ENTROPY_CALLS + ' saídas do gerador do firmware (~5 s)...')
            t = Date.now()
            const gen = createKey(
              (i) => logger.log('[keygen] gerador do firmware ' + (i + 1) + '/' + ENTROPY_CALLS),
              { useEncryptKey: !!probe.ok, format: probe.format }
            )
            finish('entropia e chave', t, { protection: gen.protection, entropyMs: gen.entropyMs, perCallMs: gen.perCallMs })
            report.protection = gen.protection
            report.entropyMs = gen.entropyMs
            report.perCall = summary(gen.perCallMs)
          }

          if (!curve) {
            await step('new EC', 'Montando a curva (~14 s). Não toque no relógio...')
            this.keepScreenOn()
            t = Date.now()
            curve = new EC('secp256k1')
            curveMs = finish('new EC', t)
          }
          report.curveMs = curveMs

          await step('getPublic (endereço)', 'Calculando o endereço (~20 s). Não toque no relógio...')
          this.keepScreenOn()
          t = Date.now()
          const address = finishWallet(curve)
          report.addressMs = finish('getPublic (endereço)', t)
          report.address = address
          report.protection = walletInfo().protection
          this.state.address = address
        })
        .then(() => {
          logger.log('[keygen] ' + JSON.stringify(report))
          const p = report.probe
          this.setBody(
            [
              report.existing ? '— carteira já existia —' : '— carteira gerada no relógio —',
              'Endereço:',
              String(report.address),
              '',
              'Guarda: ' + (report.protection === 'encryptKey' ? 'cifrada com encryptKey (PUF)' : 'SEM cifra (arquivo do app)'),
            ]
              .concat(
                p
                  ? [
                      '',
                      '— teste do encryptKey —',
                      'resultado: ' + (p.ok ? 'OK' : 'FALHOU') + (p.reason ? ' (' + p.reason + ')' : ''),
                      'formato: ' + (p.format || 'nenhum disponível'),
                      'saída: ' + p.shape16 + ' · determinístico: ' + p.deterministic,
                      'entradas distintas: ' + p.distinctInputs + ' · 32 B: ' + p.len32,
                      'igual ao teste anterior: ' + p.sameAsPrevious,
                    ]
                  : []
              )
              .concat(report.previousBroken ? ['', 'Carteira anterior não decifrava: ' + report.previousBroken] : [])
              .concat(report.replaced ? ['', 'Carteira anterior (arquivada): ' + report.replaced] : [])
              .concat(['', 'tempo por etapa (ms):'], done.map((d) => '  ' + d.step + ': ' + d.ms))
              .concat(report.perCall ? ['  gerador (por chamada): mediana ' + report.perCall.median + ', ' + report.perCall.min + '–' + report.perCall.max] : [])
              .concat(['', 'Mintar USDT para este endereço:', 'node contracts/scripts/mint.mjs <endereço> 100'])
          )
          if (report.existing) {
            this.state.resetArmedUntil = Date.now() + RESET_WINDOW_MS
            this.setStatus('Carteira ' + shortHex(report.address) + ' já existe. Para gerar OUTRA, toque em "Gerar chave" de novo em até ' + RESET_WINDOW_MS / 1000 + ' s.')
          } else {
            this.setStatus('Carteira ' + shortHex(report.address) + (report.protection === 'encryptKey' ? ' (cifrada)' : ' (sem cifra)'))
          }
        })
        .catch((err) => {
          logger.log('[keygen] erro: ' + String((err && err.message) || err) + ' etapas: ' + JSON.stringify(done))
          this.setStatus('Falha ao gerar a chave: ' + String((err && err.message) || err))
        })
        .then(() => {
          this.releaseScreen()
          // Terminou sem reiniciar: a migalha não é mais necessária.
          crumbs.clearTrace()
          this.state.busy = false
        })
    },

    // Botão "Pagar todas" (coleta repetida, 2026-12-17): paga em sequência todas as cobranças
    // pendentes aceitas, buscando de novo quando a lista acaba, até não haver mais, até
    // PAY_ALL_MAX pagamentos ou até a primeira falha. Cada pagamento é o fluxo normal do botão
    // "Pagar" (assinatura nova, autorização nova) e vira uma linha "[run] {...}" no log e em
    // runs.json; no fim a tela mostra mediana e quartis.
    payAll() {
      if (this.state.busy) return
      this.state.busy = true
      const runs = []
      const loop = () => {
        const invoice = this.state.invoices.find((i) => !i.paid)
        if (!invoice) {
          return this.fetchInvoices(true).then((n) => (n && runs.length < PAY_ALL_MAX ? loop() : null))
        }
        this.setStatus('Pagamento ' + (runs.length + 1) + ' (todas)...')
        this.keepScreenOn()
        return Promise.resolve()
          .then(() => this.signAndPay(invoice))
          .then((result) => {
            this.releaseScreen()
            crumbs.clearTrace()
            const run = logRun(invoice, result)
            runs.push(run)
            if (run.httpStatus !== 200) throw new Error('pagamento ' + runs.length + ' não foi aceito: ' + paymentSummary(result.payment))
            invoice.paid = true
            if (runs.length >= PAY_ALL_MAX) return null
            // Pausa curta entre pagamentos: devolve o controle ao sistema antes da próxima assinatura.
            return new Promise((resolve) => setTimeout(resolve, 1000)).then(loop)
          })
      }
      Promise.resolve()
        .then(() => (this.state.invoices.length ? null : this.fetchInvoices(true)))
        .then(loop)
        .catch((err) => {
          logger.log('[payAll] erro: ' + String((err && err.message) || err))
          this.setStatus('Parou: ' + String((err && err.message) || err))
        })
        .then(() => {
          this.releaseScreen()
          crumbs.clearTrace()
          this.state.busy = false
          const ok = runs.filter((r) => r.httpStatus === 200)
          const step = (prefix) => ok.map((r) => (r.steps.find((s) => s.step.indexOf(prefix) === 0) || {}).ms)
          this.setBody(
            ['— Pagar todas: ' + ok.length + ' de ' + runs.length + ' pagos —'].concat([
              describe('chave', step('1 ')),
              describe('hash', step('2 ')),
              describe('assinatura', step('4 ')),
              describe('até assinar', ok.map((r) => r.signMs)),
              describe('HTTP', ok.map((r) => r.httpMs)),
              describe('servidor', ok.map((r) => r.server && r.server.totalMs)),
              describe('  verify', ok.map((r) => r.server && r.server.verifyMs)),
              describe('  envio tx', ok.map((r) => r.server && r.server.submitMs)),
              describe('  confirmação', ok.map((r) => r.server && r.server.confirmMs)),
              describe('total', ok.map((r) => r.totalMs)),
            ])
          )
          if (ok.length) this.setStatus('Pagar todas: ' + ok.length + ' pago(s). Linhas [run] no log.')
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

      // ---- etapa 1: chave (decifrada no relógio; encryptKey do firmware) --------------------
      crumbs.beginStep('1 chave', done)
      this.setStatus('1/5 Decifrando a chave...')
      t = Date.now()
      const { privateKey, address } = await this.loadKey()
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

      // ---- etapa 2: hash EIP-712 (keccak + bn.js; shared/eip712.js) -------------------------
      crumbs.beginStep('2 hash EIP-712', done)
      this.setStatus('2/5 Hash EIP-712...')
      await new Promise((resolve) => setTimeout(resolve, YIELD_MS))
      t = Date.now()
      const { digest, domainSeparator, structHash } = authorizationDigest(message)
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
          serverTimings: compactTimings(res.body && res.body.timings),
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

// Só os números do resumo de tempos do servidor (sem a lista de entradas): vai para a tela e o log.
function compactTimings(t) {
  if (!t || typeof t !== 'object') return null
  const out = {}
  for (const k of ['totalMs', 'localCheckMs', 'verifyMs', 'settleMs', 'settleChecksMs', 'submitMs', 'confirmMs', 'storeMs']) {
    if (typeof t[k] === 'number') out[k] = t[k]
  }
  return out
}

// Uma linha "[run] {...}" por pagamento (lida por invoice-server/tools/timings-report.mjs) e o
// mesmo registro em runs.json no relógio. Sem a chave e sem a assinatura: só tempos e o resultado.
function logRun(invoice, result) {
  const p = (result && result.payment) || {}
  const run = {
    at: new Date().toISOString(),
    id: invoice.id,
    httpStatus: p.ok ? p.httpStatus : null,
    error: p.ok ? (p.body && p.body.error) || null : p.error || null,
    tx: p.ok ? (p.paymentResponse && p.paymentResponse.transaction) || (p.body && p.body.transaction) || null : null,
    steps: result ? result.steps : [],
    signMs: result ? result.signMs : null,
    httpMs: p.ok ? p.httpMs : null,
    totalMs: result ? result.totalMs : null,
    windowLeftS: result ? result.windowLeftS : null,
    server: p.serverTimings || null,
  }
  logger.log('[run] ' + JSON.stringify(run))
  appendRun(run)
  return run
}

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
