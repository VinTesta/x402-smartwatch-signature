# zepp-app

Mini app Zepp OS para o Amazfit Bip 6: **Device App** (relógio), **Side Service** e **Settings App**
(os dois últimos rodam no app Zepp do celular).

**Estado (2026-12-01):** pagamento x402 implementado: o relógio lista as cobranças da carteira,
confere, mostra, assina a autorização EIP-3009 e paga por `POST /invoice/{id}/payment`. Token:
**USDT (United States Dollar Testa) na Ethereum Sepolia** ([`../contracts/`](../contracts/)), com
domínio EIP-712 fixo em `shared/config.js`. Validado no Node ponta a ponta e com **pagamento real
liquidado na Sepolia** assinado pelo código do relógio (`tools/x402-check.mjs --sepolia`); falta
o teste no aparelho. Resultados da Fase 2 (assinatura EIP-712)
em [`../docs/fase-2-assinatura-eip712.md`](../docs/fase-2-assinatura-eip712.md).

## Estrutura

| Caminho | Onde roda | O que faz |
|---|---|---|
| `app.js` | relógio | `App(BaseApp(...))`: obrigatório para o `BasePage` do ZML funcionar |
| `page/index.js` | relógio | Tela: "Buscar cobranças", "Próxima", "Pagar". `signAndPay()` monta a autorização, faz o hash EIP-712, assina (secp256k1) e paga |
| `page/index.[rs].layout.js`, `utils/layout.js` | relógio | Layout (telas redonda e quadrada) |
| `utils/crumbs.js` | relógio | Migalhas: grava a etapa da assinatura em arquivo; após um reboot a tela mostra onde parou |
| `app-side/index.js` | celular | `address.get`, `invoices.list` (`GET /invoice?payer=…&status=pending`), `invoice.pay` (`POST /invoice/{id}/payment` com `PAYMENT-SIGNATURE`), `key.get` (chave de teste, só na hora de assinar) |
| `setting/index.js` | celular | URL do servidor e chave privada de **teste**; mostra o endereço derivado |
| `shared/config.js` | ambos | Constantes, **domínio EIP-712 fixo**, rede x402, **política de gasto**, métodos da mensageria |
| `shared/x402.js` | ambos | Conferência da cobrança, autorização EIP-3009 e `PaymentPayload` v2 (puro, sem `BigInt`) |
| `shared/base64.js` | celular | base64 de JSON em UTF-8 sem `btoa`/`TextEncoder` (headers do x402) |
| `shared/eth-address.js` | só celular | Endereço a partir da chave (o `getPublic` é caro demais no relógio) |
| `tools/x402-check.mjs` | Node | Teste ponta a ponta sem o relógio (ver abaixo) |

Bibliotecas: `@zeppos/zml` (mensageria), `elliptic`, `js-sha3`, `bn.js` (JS puro, sem `BigInt`).
Do `elliptic` importam-se só `lib/elliptic/ec/index.js` e `lib/elliptic/utils.js`: a raiz do pacote
lê o próprio `package.json`, que o Rollup do Zeus não empacota.

## Buscar cobranças (relógio)

1. `address.get`: endereço da carteira (calculado no celular; a chave não trafega).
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

1. **Chave:** pede ao celular `{ privateKey, address }`. Confere de novo a carteira e a cobrança.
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

## Restrições (fase de teste)

- A chave é digitada no celular e o app Zepp a registra em log: use **somente carteira de teste**.
  Enquanto for assim, o celular conhece a chave e nada do que o relógio confere protege de verdade.
  Na versão final a chave será gerada e guardada no relógio.
- A autorização assinada passa pelo celular e qualquer um pode submetê-la ao contrato. A proteção é
  o relógio mostrar valor e destinatário antes de assinar. O servidor recusar depois não basta.
- O endereço vem do celular; um valor falso só causa negação de serviço.

## Como rodar

```bash
npm install
zeus build
zeus bridge            # connect → install; deixe aberto para ver os logs do relógio e do celular
```

**Carteira e servidor embutidos (desde 2026-12-03).** O Settings App não aparece no app Zepp, então
a chave de teste e a URL vão embutidas no Side Service, num arquivo gerado a partir do `.env` da
raiz e **fora do git** (o repositório é público e essa carteira é dona do contrato USDT):

```bash
node zepp-app/tools/gen-test-wallet.mjs   # gera zepp-app/shared/test-wallet.js
cd zepp-app && zeus build                 # a chave vai só para o bundle do celular (app-side), não para o relógio
```

Os valores embutidos têm prioridade sobre o Settings App (que pode guardar chave/URL antigas sem dar
para ver). Sem o arquivo gerado, o build falha: copie `shared/test-wallet.example.js` ou rode o
gerador. A tela do relógio mostra a carteira e o servidor consultados.

### Teste no Node (sem o relógio)

Com `npm install` feito aqui e em `../invoice-server`:

```bash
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
