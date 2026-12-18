# contracts

Token de pagamento dos testes: **USDT (United States Dollar Testa)**, um ERC-20 de 6 casas com
**EIP-3009** (`transferWithAuthorization`). É o que permite ao x402 (esquema `exact`) mover tokens com
uma assinatura off-chain do pagador (o relógio), sem ele pagar gás: quem envia a transação é o
facilitator.

Contrato copiado do projeto `devpira-x402` (mesmo código, mesmas versões de compilador).

## Deploy atual

| | |
|---|---|
| Rede | Ethereum Sepolia (`eip155:11155111`) |
| Endereço | [`0xaD7F53169D4462b03a4Eab55CD65085921259961`](https://sepolia.etherscan.io/address/0xaD7F53169D4462b03a4Eab55CD65085921259961) |
| Domínio EIP-712 | `name` = `United States Dollar Testa`, `version` = `1`, `chainId` = 11155111, `verifyingContract` = o endereço acima |
| Compilador | solc 0.8.39, otimizador 200 runs, EVM `cancun`, OpenZeppelin 5.6.1 |

Registro completo (transação de deploy, bloco, `DOMAIN_SEPARATOR`): [`deployments/11155111.json`](deployments/11155111.json).
O mesmo domínio está fixo no relógio (`zepp-app/shared/config.js`) e no servidor
(`invoice-server/lib/token.js`); trocar de token exige mudar os dois e recompilar o app.

## Detalhes do contrato que importam para o relógio

- `transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s)` exige
  `block.timestamp > validAfter`, `block.timestamp < validBefore`, nonce não usado e assinatura do
  `from` (ECDSA do OpenZeppelin: rejeita `s` alto, por isso o relógio assina com `canonical: true`).
- Cada `(from, nonce)` só vale uma vez (`authorizationState`); o servidor usa o id da cobrança como nonce.
- `mint` é só do dono (quem fez o deploy).

## Rodar

```bash
npm install
npm run compile        # artifacts/USDT.json (ABI + bytecode)
npm run deploy         # lê e atualiza o .env da RAIZ do repositório
```

`scripts/deploy.mjs` é idempotente:
1. gera as carteiras que faltarem (vendedor/facilitator) e a `MERCHANT_API_KEY`;
2. faz o deploy só se `TOKEN_ADDRESS` ainda não tiver contrato;
3. confere on-chain nome, versão, casas, dono e o `DOMAIN_SEPARATOR`;
4. completa o saldo da carteira do relógio até 10.000 USDT;
5. completa o ETH de gás do facilitator até 0,01 ETH (vindo do deployer).

Precisa de `DEPLOYER_PRIVATE_KEY` no `.env` da raiz, com ETH na Sepolia.

## Papéis das carteiras (todas de teste)

| Variável no `.env` | Papel |
|---|---|
| `DEPLOYER_*` | dono do contrato: faz deploy e mint; dá ETH ao facilitator |
| `PAYER_*` | carteira do relógio (vai no Settings App). Tem USDT; não precisa de ETH |
| `SELLER_*`, `PAY_TO` | vendedor: recebe os pagamentos |
| `FACILITATOR_*` | envia o `transferWithAuthorization` e paga o gás. Aqui é a carteira do vendedor |

O contrato não está verificado no Etherscan (o código-fonte está aqui).
