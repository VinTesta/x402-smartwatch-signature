# invoice-server

Servidor em **NestJS 11 + TypeScript** (desde 2026-12-04; antes era Node puro). A API — rotas, JSON,
status e headers x402 — não mudou.

Servidor HTTP de cobrança com **x402 v2** (esquema `exact`, EIP-3009) na **Ethereum Sepolia**, com
o token do próprio projeto, o **USDT (United States Dollar Testa)** ([`../contracts/`](../contracts/)),
e **facilitator próprio**. O lojista cria a cobrança; o relógio lista as cobranças da sua carteira,
assina a autorização e paga; o servidor confere, liquida on-chain e devolve a transação.

**Estado (2026-12-01):** 33 testes (facilitator oficial do x402 rodando local, chain falsa);
`/verify` conferido contra o contrato real; **pagamentos reais liquidados na Sepolia**, inclusive
com a assinatura feita pelo código do relógio (`zepp-app/tools/x402-check.mjs --sepolia`).

### Por que facilitator próprio

O facilitator público (`x402.org`) só liquida tokens conhecidos (USDC) e não atende a Ethereum
Sepolia. O servidor roda a **mesma lógica oficial** (`ExactEvmScheme` do `@x402/evm`) com uma
carteira nossa que envia o `transferWithAuthorization` e paga o gás (`FACILITATOR_PRIVATE_KEY`).
O facilitator não toca nos fundos: o contrato só move o que o relógio assinou.

## Fluxo

```
Lojista ── POST /invoice ──▶ servidor ── grava ──▶ store (Upstash Redis / memória)
                               └── push (ntfy, opcional) ──▶ celular ── espelho Zepp ──▶ relógio vibra

Relógio ─▶ celular ─ GET /invoice?payer=0x… ─▶ cobranças pendentes + requisitos x402
Relógio assina a autorização EIP-3009 (nonce = id da cobrança)
Relógio ─▶ celular ─ POST /invoice/{id}/payment  (PAYMENT-SIGNATURE) ─▶ servidor
   conferência local (viem) → facilitator /verify → /settle
   ◀── 200 + PAYMENT-RESPONSE (transação)   ou   402 + PAYMENT-REQUIRED + motivo
```

O **id da cobrança** é um bytes32 (`keccak256` do conteúdo + salt) e é usado como **nonce** da
autorização EIP-3009. O contrato do token não aceita o mesmo nonce duas vezes, então cada cobrança é
paga no máximo uma vez, com garantia on-chain.

## Rotas

| Rota | O que faz |
|---|---|
| `POST /invoice` | Cria uma cobrança. Exige `Authorization: Bearer <MERCHANT_API_KEY>`. |
| `GET /invoice?payer=0x…[&status=pending][&limit=10]` | Lista as cobranças da carteira, da mais nova para a mais antiga. |
| `POST /invoice/{id}/payment` | Recurso protegido por x402: recebe o pagamento, confere e liquida. Aceita barra no fim. |
| `POST /validate` | (Fase 2) Valida uma assinatura EIP-712 avulsa com o `viem`. Mantida para reproduzir o E22. |
| `GET /health` | Configuração sem segredos: `store` (`memory`/`upstash`), facilitator, se a chave do lojista, o `PAY_TO` e os avisos estão configurados. **`"store": "memory"` na Vercel = cobranças somem entre instâncias.** |

### `POST /invoice`

```json
{ "payer": "0x…", "payTo": "0x…", "amount": "10000", "description": "Café", "ttlSeconds": 86400 }
```

| Campo | Regra |
|---|---|
| `payer` | obrigatório; a carteira que vai pagar (a do relógio) |
| `payTo` | opcional se `PAY_TO` estiver configurado |
| `amount` | inteiro em unidades mínimas (o USDT tem 6 casas: `"10000"` = 0,01 USDT) |
| `description` | opcional, até 140 caracteres (vai para a tela do relógio e para o aviso) |
| `ttlSeconds` | opcional, 60 s a 30 dias (padrão `INVOICE_TTL` ou 24 h) |

Endereço com maiúsculas e minúsculas misturadas precisa ter checksum EIP-55 válido (erro de
digitação no `payTo` manda o dinheiro para outro lugar). Resposta `201 { ok, invoice, notification }`.
Erros: `400` (entrada), `401` (chave do lojista), `503` (servidor sem `MERCHANT_API_KEY`).

Objeto `invoice` (o mesmo em todas as rotas):

```json
{
  "id": "0x…(64 hex)",
  "status": "pending | settling | paid | expired | failed",
  "payer": "0x…", "payTo": "0x…", "amount": "10000",
  "asset": "0xaD7F53169D4462b03a4Eab55CD65085921259961", "network": "eip155:11155111",
  "description": "Café", "createdAt": "…", "expiresAt": "…", "maxTimeoutSeconds": 120,
  "salt": "0x…", "payment": null,
  "display": { "symbol": "USDT", "decimals": 6 },
  "paymentRequirements": {
    "scheme": "exact", "network": "eip155:11155111", "asset": "0xaD7F…", "amount": "10000",
    "payTo": "0x…", "maxTimeoutSeconds": 120, "extra": { "name": "United States Dollar Testa", "version": "1" }
  }
}
```

Depois de paga, `payment` = `{ transaction, network, payer, via: "facilitator" | "onchain", settledAt, validAfter, validBefore }`.

### `GET /invoice`

`200 { ok, payer, count, now, invoices }`. `now` é a hora do servidor, para o relógio comparar com
a dele (a janela `validBefore` é calculada no relógio). Sem `payer` ou com parâmetro inválido → `400`.
A listagem é pública por carteira: **concessão da fase de teste** (quem souber o endereço vê as cobranças).

### `POST /invoice/{id}/payment`

Header `PAYMENT-SIGNATURE: base64(JSON)` com o `PaymentPayload` v2:

```json
{
  "x402Version": 2,
  "accepted": { "...": "os paymentRequirements da cobrança" },
  "payload": {
    "authorization": { "from": "0x…", "to": "<payTo>", "value": "<amount>", "validAfter": "0",
                       "validBefore": "<agora + maxTimeoutSeconds>", "nonce": "<id da cobrança>" },
    "signature": "0x…(130 hex, r‖s‖v)"
  }
}
```

| Situação | Resposta |
|---|---|
| sem `PAYMENT-SIGNATURE` | `402` + header `PAYMENT-REQUIRED` (base64 do `PaymentRequired` v2) |
| header ilegível, requisitos aceitos diferentes, `nonce ≠ id`, `from ≠ payer`, `to ≠ payTo`, `value ≠ amount`, janela inválida, assinatura que não confere ou `s` alto | `402` com `error`, `message` e `checks` (cada verificação com ✓/✗), sem chamar o facilitator |
| facilitator recusa (`/verify` ou `/settle`) | `402` com o motivo do facilitator |
| pago | `200` + header `PAYMENT-RESPONSE` (base64 de `{ success, transaction, network, payer }`) |
| já paga / liquidação em andamento / nonce usado em outra transação | `409` |
| vencida | `410` · inexistente `404` · id malformado `400` · facilitator fora do ar `502` |

Ordem: conferência local (incluindo a assinatura, de novo com o `viem`) → trava da cobrança →
`/verify` → `/settle`. Se a liquidação falha ou a resposta se perde, o servidor consulta a
blockchain: se o nonce já foi usado numa transação que pagou esta cobrança (por exemplo, um celular
malicioso liquidou por conta própria), a cobrança é marcada como paga (`via: "onchain"`).

## Configuração

Veja `.env.example`. Localmente, `npm start` lê o `.env` da **raiz** do repositório (gerado por
`contracts/scripts/deploy.mjs`, que já traz carteiras, token e `MERCHANT_API_KEY`).

| Variável | Uso | Padrão |
|---|---|---|
| `MERCHANT_API_KEY` | chave do lojista para `POST /invoice` (obrigatória para criar) | — |
| `PAY_TO` | destinatário padrão (o vendedor) | — |
| `FACILITATOR_PRIVATE_KEY` | carteira do facilitator próprio (paga o gás; precisa de ETH na Sepolia) | — (sem ela: 502 nos pagamentos) |
| `RPC_URL` | RPC da Ethereum Sepolia | `https://ethereum-sepolia-rpc.publicnode.com` |
| `FACILITATOR_URL` | alternativa: facilitator externo por HTTP | — |
| `INVOICE_TTL` | vencimento padrão das cobranças (s) | `86400` |
| `MAX_TIMEOUT_SECONDS` | janela da autorização (`validBefore = agora + isto`) | `120` |
| `NTFY_TOPIC`, `NTFY_URL` | aviso por push; sem tópico, não avisa | `ntfy.sh` |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis (ou `UPSTASH_REDIS_REST_*`); sem elas, memória | — |
| `PORT` | porta local | `3000` |

Na Vercel, **sem Upstash as cobranças não persistem** (cada invocação pode ser uma instância nova).

## Rodar e testar

```bash
npm install
npm test                                              # build (tsc) + 37 testes: app Nest real, só a infraestrutura trocada
npm start                                             # build + http://localhost:3000 (lê ../.env)
node --env-file=../.env tools/facilitator-check.mjs   # /verify contra o contrato real (não gasta nada; precisa do build)
node --env-file=../.env tools/pay.mjs --server http://localhost:3000   # pagamento REAL (0,01 USDT)
PAYER_PRIVATE_KEY=0x… node tools/sign-payment.mjs <url> <id>          # header PAYMENT-SIGNATURE para curl
node --env-file=../.env tools/create-invoices.mjs --payer 0x<relógio> --count 10   # cobranças para a coleta repetida (exige Upstash)
node --env-file=../.env tools/timings-report.mjs --payer 0x<relógio> --watch-log bridge.txt --json coleta.json  # mediana, quartis, CV
```

### Tempos do pagamento (desde 2026-12-17)

Cada `POST /invoice/{id}/payment` mede as próprias etapas (`src/common/timings.ts`, com
`AsyncLocalStorage`): conferência local, `verify` do facilitator e, dentro do `settle`, as
conferências no nó, o **envio da transação** (`writeContract`, até o hash) e a **espera pela
confirmação** (`waitForTransactionReceipt`), além do tempo no armazenamento. O resumo volta no corpo
da resposta (`timings`) e fica gravado em `invoice.payment.timings`; com o Upstash, sobrevive às
invocações da Vercel e é lido depois por `tools/timings-report.mjs`. A diferença entre o HTTP medido
no celular e o `totalMs` do servidor é a rede, o TLS e a partida a frio da função.

## Vercel

Uma única função (`api/nest.js` → `dist/serverless.js`) recebe todas as rotas; o app Nest é criado
uma vez por instância. Tudo está no `vercel.json`, que tem prioridade sobre o painel:

| Campo | Valor | Por quê |
|---|---|---|
| `framework` | `null` (Other) | não deixar a Vercel autodetectar NestJS e ignorar a função |
| `buildCommand` | `npm run vercel-build` | `tsc` para `dist/` + um `public/` mínimo (`robots.txt`) |
| `outputDirectory` | `public` | sem framework e com build, a Vercel exige uma pasta de saída estática |
| `rewrites` | `/:path*/` e `/:path*` → `/api/nest?__path=…` | o handler restaura o caminho original para o roteamento do Nest |
| `functions` | `api/nest.js`: `maxDuration` 60, `includeFiles` `dist/**` | a liquidação espera 1 bloco (~12 s) |

`engines.node` = `22.x`. Variáveis de ambiente: as da tabela "Configuração".

## Estrutura (`src/`)

Um módulo por responsabilidade. Controllers só traduzem HTTP; a regra de negócio fica nos services e
em funções puras; a infraestrutura entra por tokens de injeção (`common/tokens.ts`) e é trocada nos testes.

| Módulo / arquivo | Responsabilidade |
|---|---|
| `invoices/` | `GET`/`POST /invoice`: controller, `InvoicesService`, `MerchantKeyGuard` (Bearer), `invoice.model.ts` (validação, id, status, visão pública) |
| `payments/` | `POST /invoice/:id/payment`: controller, `PaymentsService` (fluxo x402: 402, trava, verify, settle, reconciliação), `payment-check.ts` (conferência local), `signature.ts` (viem) |
| `health/` | `GET /health`: configuração sem segredos |
| `legacy/` | `POST /validate` (Fase 2) |
| `store/` | `InvoiceStore`: `MemoryInvoiceStore`, `UpstashInvoiceStore` (REST) |
| `facilitator/` | `Facilitator`: `LocalFacilitator` (ExactEvmScheme oficial + carteira que paga o gás), `HttpFacilitator`, `MissingFacilitator` |
| `chain/` | `ViemChainReader`: `authorizationState`, `AuthorizationUsed`, `Transfer` |
| `notifications/` | `Notifier`: `NtfyNotifier`, `DisabledNotifier` |
| `config/` | `loadConfig(env)` (global), relógio injetável |
| `token/`, `x402/` | token USDT (domínio EIP-712 fixo) e formatos x402 v2 |
| `common/` | `ApiError` + filtro (JSON `{ ok, error, message }`), middlewares (corpo JSON, `no-store`) |
| `bootstrap.ts`, `main.ts`, `serverless.ts` | criação do app; entrada local; entrada da Vercel |

O deploy atual usa uma cópia destes arquivos no repositório
[`VinTesta/smartwatch-x402-events`](https://github.com/VinTesta/smartwatch-x402-events); mudanças
aqui precisam ser copiadas para lá (`src/`, `api/nest.js`, `test/`, `tools/`, `tsconfig*.json`, `package.json`; lá o `vercel.json` tem a rota `/` da Fase 1 a mais).
