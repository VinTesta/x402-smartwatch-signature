# zepp-app

Mini app Zepp OS para o Amazfit Bip 6: **Device App** (relógio), **Side Service** e **Settings App**
(os dois últimos rodam no app Zepp do celular).

**Estado (2026-12-17):** a carteira é **gerada e guardada no relógio**. O celular não recebe, não
guarda e não digita chave nenhuma (os métodos `key.get` e `address.get` foram removidos). O relógio
lista as cobranças da carteira, confere, mostra, assina a autorização EIP-3009 e paga por
`POST /invoice/{id}/payment`. Token: **USDT (United States Dollar Testa) na Ethereum Sepolia**
([`../contracts/`](../contracts/)), com domínio EIP-712 fixo em `shared/config.js`.

## Estrutura

| Caminho | Onde roda | O que faz |
|---|---|---|
| `app.js` | relógio | `App(BaseApp(...))`: obrigatório para o `BasePage` do ZML funcionar |
| `page/index.js` | relógio | Tela: "Buscar cobranças", "Pagar" (a primeira cobrança aceita), "Pagar todas" (coleta repetida) e "Gerar chave". `signAndPay()` decifra a chave, monta a autorização, faz o hash EIP-712, assina (secp256k1) e paga |
| `utils/wallet.js` | relógio | Geração da chave (16 saídas do gerador do firmware + keccak256), guarda em `wallet.json` (sem cifra no Bip 6: o `encryptKey` reiniciou o relógio e está desligado), endereço calculado no relógio |
| `utils/native.js` | relógio | Chamadas nativas do `@zos/crypto` (`createChiper`, `encryptKey`) com migalha e lista de bloqueio |
| `utils/runs.js`, `utils/stats.js` | relógio | Registro dos pagamentos medidos (`runs.json`) e mediana/quartis |
| `shared/eip712.js` | ambos | Hash EIP-712 da autorização |
| `page/index.[rs].layout.js`, `utils/layout.js` | relógio | Layout (telas redonda e quadrada) |
| `utils/crumbs.js` | relógio | Migalhas: grava a etapa da assinatura em arquivo; após um reboot a tela mostra onde parou |
| `app-side/index.js` | celular | `invoices.list` (`GET /invoice?payer=…&status=pending`) e `invoice.pay` (`POST /invoice/{id}/payment` com `PAYMENT-SIGNATURE`). Só transporte; apaga a chave antiga do `settingsStorage`, se houver |
| `setting/index.js` | celular | Só a URL do servidor |
| `shared/config.js` | ambos | Constantes, **domínio EIP-712 fixo**, rede x402, **política de gasto**, métodos da mensageria |
| `shared/x402.js` | ambos | Conferência da cobrança, autorização EIP-3009 e `PaymentPayload` v2 (puro, sem `BigInt`) |
| `shared/base64.js` | celular | base64 de JSON em UTF-8 sem `btoa`/`TextEncoder` (headers do x402) |
| `tools/x402-check.mjs` | Node | Teste ponta a ponta sem o relógio (ver abaixo) |
| `tools/wallet-check.mjs` | Node | Teste da carteira (`utils/wallet.js`) com `@zos/fs` e `@zos/crypto` simulados |

Bibliotecas: `@zeppos/zml` (mensageria), `elliptic`, `js-sha3`, `bn.js` (JS puro, sem `BigInt`).
Do `elliptic` importam-se só `lib/elliptic/ec/index.js` e `lib/elliptic/utils.js`: a raiz do pacote
lê o próprio `package.json`, que o Rollup do Zeus não empacota.

## Buscar cobranças (relógio)

1. Endereço da carteira: lido de `wallet.json`, no relógio.
2. `invoices.list`: até 5 cobranças pendentes desta carteira + a hora do servidor.
3. **Conferência** de cada uma (`checkInvoice`). O relógio recusa, e lista o motivo, cobrança:
   - de outra carteira;
   - em rede, token ou domínio EIP-712 diferentes dos fixos no app;
   - acima do limite de gasto (`POLICY.maxAmount`, 1 USDT);
   - com janela de validade fora de 60–600 s.
4. Mostra a primeira cobrança aceita. Valor e destinatário saem dos **mesmos campos que serão
   assinados**; o destinatário aparece inteiro; as casas decimais são as do token fixo, não as que o
   celular mandar. A descrição aparece como "texto do lojista" (não verificada).
5. Avisa se a hora do relógio estiver mais de 30 s longe da do servidor (a janela sai do relógio).
6. **Monta a curva uma única vez na sessão** (~14 s, tela acesa).

## Pagar (relógio, `signAndPay`)

1. **Chave:** lida do arquivo no relógio e conferida pela marca (`unlockKey`; o caminho cifrado,
   `encryptKey(salt)` XOR o arquivo, existe no código mas está desligado no Bip 6). Confere de novo a carteira e a cobrança.
2. **Autorização EIP-3009** montada no relógio: `from` = carteira, `to` = `payTo`, `value` =
   `amount`, `validAfter` = `"0"`, `validBefore` = agora + `maxTimeoutSeconds` (120 s),
   `nonce` = id da cobrança. Depois, o hash EIP-712:
   `keccak256(0x1901 ‖ domainSeparator ‖ hashStruct)`, igual à Fase 2.
3. **Curva:** já montada ao buscar (só monta aqui se ainda não existir).
4. **Assinatura:** RFC 6979, `s` baixo, `v = 27 + recoveryParam` (~22 s). Aparece na tela antes do envio.
5. **Pagamento:** `invoice.pay` → Side Service codifica o `PaymentPayload` em base64 →
   `POST /invoice/{id}/payment`. A tela mostra `PAGA ✓` com a transação ou o motivo da recusa (cada
   verificação do servidor com ✓/✗), o tempo celular↔servidor e quanto sobrava da janela.

Antes de cada etapa: migalha em arquivo, status na tela e pausa curta. A tela fica acesa durante a
assinatura. **Não toque no relógio até terminar.**

## Carteira no relógio (botão "Gerar chave")

Um toque faz tudo, com uma linha `[keygen]` no log por etapa e migalha antes de cada uma:

1. Se já existe carteira: confere que a chave decifra e só mostra o endereço. **Trocar de
   carteira:** tocar em "Gerar chave" de novo em até 5 s; a atual vai para `wallet.old-<hora>.json`
   (não é apagada) e uma nova é gerada. Se não decifra (o
   segredo do `encryptKey` mudou), o arquivo vai para `wallet.broken.json` e outra é gerada.
2. Teste isolado do `encryptKey` (bytes diferentes da entrada, determinístico, entradas diferentes
   dão saídas diferentes, 32 B dão 32 B, comparação com o teste anterior por hash). **No Bip 6
   (firmware 4.6.0.3) a função reiniciou o relógio com `Uint8Array` e com `ArrayBuffer`; por isso a
   lista de formatos está vazia (`ENCRYPTKEY_FORMATS = []`), o teste falha sem chamar a função e a
   chave fica em claro.**
3. 16 chamadas ao gerador de chaves do firmware (~5 s) combinadas com keccak256 dão a chave. Se o
   teste passou, ela vai cifrada para `wallet.json` (`ct = d XOR encryptKey(salt)`); senão, em
   claro, e a tela diz isso.
4. Curva (~14 s, fica pronta para os pagamentos) e endereço (~20 s, uma vez só). O endereço aparece
   na tela. Se o relógio reiniciar, tocar de novo retoma: a chave é gravada antes do endereço.

Depois, mintar USDT de teste para o endereço (a carteira não precisa de ETH):
`node contracts/scripts/mint.mjs 0x<endereço> 100`.

A chave não tem cópia de segurança: desinstalar o app apaga `wallet.json` e a carteira (só rede de
teste). A autorização assinada passa pelo celular e qualquer um pode submetê-la ao contrato; a
proteção é o relógio mostrar valor e destinatário antes de assinar.

## Coleta repetida

- **Pagar todas:** com várias cobranças criadas para a carteira
  (`node --env-file=.env invoice-server/tools/create-invoices.mjs --payer 0x<endereço> --count 10`),
  paga todas em sequência. Cada pagamento gera uma linha `[run] {...}` no log, com os tempos do
  relógio e os do servidor (verify, envio da transação, confirmação).
- Resumo: `node --env-file=.env invoice-server/tools/timings-report.mjs --payer 0x<endereço>
  --watch-log log-do-bridge.txt --json docs/evidencias/coleta.json`.

## Como rodar

```bash
npm install
zeus build
zeus bridge            # connect → install; deixe aberto para ver os logs do relógio e do celular
```

A URL do servidor vem do Settings App ou, sem ela, de `DEFAULT_SERVER_URL` (`shared/config.js`).

### Teste no Node (sem o relógio)

Com `npm install` feito aqui e em `../invoice-server`:

```bash
node zepp-app/tools/wallet-check.mjs                        # carteira do relógio (geração, guarda, endereço)
node zepp-app/tools/x402-check.mjs 50                       # na raiz do repositório; chain falsa
node --env-file=.env zepp-app/tools/x402-check.mjs --sepolia # 1 pagamento REAL na Sepolia (0,01 USDT)
```

Roda o `signAndPay()` real (extraído de `page/index.js`) → Side Service real (`@zeppos/zml`
simulado em `tools/shims/`) → servidor real com o facilitator oficial do x402 local e um token
EIP-3009 falso. Confere:
- a assinatura do relógio é byte a byte a do `viem`;
- o payload passa no esquema oficial do x402 v2;
- o pagamento é liquidado;
- o que acontece quando o celular mente: rede, token, domínio, janela ou carteira trocados são
  recusados no relógio; destinatário trocado aparece na tela e o servidor recusa; valor ou
  `validBefore` adulterados no caminho → 402;
- relógio atrasado → 402;
- pagamento duplo → 409.
