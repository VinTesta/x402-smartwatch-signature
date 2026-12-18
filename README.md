# x402 no Zepp OS: assinatura de pagamentos em um smartwatch

Pesquisa e implementação de um **assinante de pagamentos [x402](https://www.x402.org/)** rodando em um
**Amazfit Bip 6 (Zepp OS)**: o relógio gera e guarda a chave, mostra o pagamento, coleta a aprovação do
usuário e assina a autorização EIP-3009/EIP-712 com ECDSA secp256k1, em JavaScript puro e sem `BigInt`.
O celular (app Zepp) apenas transporta as mensagens até o servidor de cobrança.

## Resumo

O projeto mostra que um smartwatch de entrada consegue ser a carteira de um pagamento x402, e mede
quanto isso custa. Estado em 2026-12-17, com os valores medidos no aparelho:

**O que o projeto faz hoje**

- **Gera a chave no relógio.** Um toque em "Gerar chave" combina 16 saídas do gerador de chaves do
  firmware com Keccak-256, guarda a chave no arquivo do app e mostra o endereço da carteira. A chave
  não aparece na tela, não vai para o log e não passa pelo celular.
- **Confere a cobrança antes de assinar.** Rede, token e domínio EIP-712 são fixos no app; o relógio
  recusa cobranças acima de 1 USDT ou com janela fora de 60 a 600 s e mostra o destinatário completo.
- **Assina em JavaScript puro, sem `BigInt`.** Autorização EIP-3009 em EIP-712, ECDSA secp256k1 com
  nonce do RFC 6979, idêntica byte a byte à do `viem` nos testes no Node.
- **Paga de verdade na rede de testes.** O servidor verifica e liquida com um facilitator próprio, que
  paga o gás. Cinco pagamentos feitos a partir do relógio foram confirmados na Ethereum Sepolia, três
  deles com chaves geradas no próprio relógio.
- **Resiste a um celular que altera as mensagens** (testado com um celular simulado): ele não consegue
  assinar, trocar valor ou destinatário, nem repetir um pagamento; só consegue deixar de entregar.

**Quanto custa (Amazfit Bip 6, 5 execuções registradas)**

| Etapa | Tempo no relógio | No desktop (QuickJS) |
|---|---|---|
| Montar a curva, 1 vez por sessão | 13,6 s | 34 ms (400 vezes menos) |
| Hash EIP-712 | 0,17 s | 3,5 ms |
| Assinar (`sign`) | 20,5 s de mediana (20,3 a 21,6 s) | 35 ms (590 vezes menos) |
| Calcular o endereço, 1 vez por carteira | 19,6 s | 28 ms |
| Pagamento completo, do toque ao resultado | 26,5 a 35,1 s (3 execuções) | — |

O tempo do relógio é estável (variação de 2,5% na assinatura); o que varia é a requisição ao servidor,
de 4,6 a 12,9 s.

**Limites conhecidos**

- A chave fica **sem cifra** no arquivo do app: o `encryptKey` do firmware reiniciou o relógio nos dois
  formatos testados. A proteção depende do isolamento de arquivos do Zepp OS.
- Não há cópia de segurança da chave: desinstalar o app apaga a carteira. Só para rede de testes.
- O tempo do servidor ainda não foi separado em verificação, envio e confirmação em execuções reais.
- A assinatura não tem tempo constante e a tela fica parada por cerca de 20 s enquanto ela roda.

## Estrutura

| Pasta | Conteúdo |
|---|---|
| [`article/`](article/) | O artigo, versionado |
| [`invoice-server/`](invoice-server/) | Servidor HTTP de cobrança x402 (cria, lista e recebe pagamentos) com facilitator próprio |
| [`zepp-app/`](zepp-app/) | Mini app Zepp OS: Device App (relógio) + Side Service e Settings App (celular) |
| [`contracts/`](contracts/) | Token de pagamento: USDT (United States Dollar Testa), ERC-20 com EIP-3009 na Ethereum Sepolia |
| [`docs/`](docs/) | Documentação de apoio, fotos dos testes no relógio e as [referências](docs/referencias.md) |

## Arquitetura

```
┌───────────────────────┐   BLE    ┌──────────────────────┐  HTTPS   ┌──────────────────────┐
│ Relógio (Bip 6)       │ ───────▶ │ Celular (app Zepp)   │ ───────▶ │ Servidor de cobrança │
│ chave, política,      │ ◀─────── │ Side Service:        │ ◀─────── │ HTTP 402 + middleware│
│ aprovação, assinatura │          │ só transporta        │          │ x402, verificação    │
└───────────────────────┘          └──────────────────────┘          └──────────────────────┘
```

## Estado

- **Versão do artigo (dez. 2026):** o relógio **gera e guarda a própria chave**, assina a autorização
  EIP-712 e paga cobranças x402 v2 liquidadas na **Ethereum Sepolia**, com um token próprio
  ([`contracts/`](contracts/)) e facilitator próprio no servidor. O artigo está em
  [`article/overleaf/main.pdf`](article/overleaf/main.pdf).
- **Chave:** 16 saídas do gerador de chaves do firmware combinadas com Keccak-256, guardadas no arquivo
  do app no relógio. O celular não conhece a chave. O `encryptKey` do firmware reiniciou o relógio com
  `Uint8Array` e com `ArrayBuffer`, então está desligado e a chave fica **sem cifra** no arquivo do app.
- **Tempos (5 execuções registradas):** assinatura ECDSA com mediana de 20,5 s (20,3 a 21,6 s),
  montagem da curva 13,6 s, hash EIP-712 0,17 s. Pagamento completo, do toque ao resultado: 26,5 a
  35,1 s em três execuções; a variação vem da requisição ao servidor (4,6 a 12,9 s).
- **Ainda não feito:** o servidor publicado é a versão anterior, que guarda as cobranças em memória e
  não separa o tempo de verificação, envio da transação e espera pela confirmação. O código novo já faz
  isso (ver [`invoice-server/README.md`](invoice-server/README.md)); o roteiro da coleta está em
  [`docs/coleta-repetida.md`](docs/coleta-repetida.md).
- **Histórico:** sondagem do runtime e criptografia simétrica
  ([`docs/fase-1-resultados-e-limitacoes.md`](docs/fase-1-resultados-e-limitacoes.md)) e primeira
  assinatura EIP-712 no relógio ([`docs/fase-2-assinatura-eip712.md`](docs/fase-2-assinatura-eip712.md)).

## Pagamento com a chave gerada no relógio (2026-12-17)

Fotos da tela do Amazfit Bip 6 no teste ponta a ponta de 2026-12-17: o relógio gerou uma carteira
nova, buscou uma cobrança de 0,01 USDT, assinou e pagou. A transação `0x17c57663…744f43337` foi
confirmada no bloco 12.359.450 da Ethereum Sepolia, com o gás pago pelo facilitator. Todas as fotos
dessa execução estão em [`docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/`](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/). Carteira e token são de teste, sem valor.

### Geração da chave

| Coleta da entropia | Montagem da curva | Cálculo do endereço | Carteira gerada |
|---|---|---|---|
| ![16 saídas do gerador do firmware](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/02-gerando-chave-entropia.png) | ![Montando a curva](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/03-montando-curva.png) | ![Calculando o endereço](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/04-calculando-endereco.png) | ![Carteira gerada, chave sem cifra](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/06-carteira-gerada-sem-cifra.png) |

### Busca, assinatura e pagamento

| Cobrança encontrada | Cobrança conferida | Assinando | Paga |
|---|---|---|---|
| ![Cobrança encontrada para a carteira](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/07-cobranca-encontrada.png) | ![Valor, destinatário e janela](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/14-cobranca-detalhes.png) | ![Assinando no relógio](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/08-assinando.png) | ![PAGA com o hash da transação](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/10-paga.png) |

| Etapa | Tempo |
|---|---|
| Buscar a cobrança | 0,9 s |
| Montar a curva (antes do toque) | 13,5 s |
| Ler a chave guardada | 0,05 s |
| Hash EIP-712 | 0,15 s |
| Assinar (`sign`) | 20,5 s |
| Enviar e receber o resultado (HTTP 4,6 s) | 5,6 s |
| **Do toque ao resultado** | **26,5 s** |

| Assinatura | Digest e tempos | Tempos |
|---|---|---|
| ![Assinatura v, r, s](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/11-assinatura.png) | ![Digest e tempos](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/12-digest-tempos.png) | ![Tempos por etapa](docs/imagens_png_smartwatch/pagamento_com_chave_no_smartwatch/13-tempos.png) |

## Registros anteriores: pagamentos com a chave vinda do celular

Fotos das duas execuções com pagamento liquidado antes de a chave ir para o relógio. Elas são as
execuções C e D da tabela de tempos do artigo.

**2026-12-04** (assinatura 21,2 s; requisição ao servidor 12,9 s; do toque ao resultado 35,1 s)

| Cobrança | Paga | Tempos |
|---|---|---|
| ![Cobrança](docs/imagens/fase3-1-cobranca.jpeg) | ![Paga](docs/imagens/fase3-2-paga.jpeg) | ![Tempos](docs/imagens/fase3-3-tempos.jpeg) |

**2026-12-09** (assinatura 21,4 s; requisição ao servidor 8,7 s; do toque ao resultado 31,5 s)

| Cobrança | Paga | Tempos | Total |
|---|---|---|---|
| ![Cobrança](docs/imagens_png_smartwatch/pagamento2-2-cobranca.png) | ![Paga](docs/imagens_png_smartwatch/pagamento2-5-paga.png) | ![Tempos](docs/imagens_png_smartwatch/pagamento2-8-tempos.png) | ![Total](docs/imagens_png_smartwatch/pagamento2-9-tempos-total.png) |

## Registros anteriores: primeira assinatura (2026-11-24)

Fotos da tela do Amazfit Bip 6 nos testes de 2026-11-24, quando a chave ainda vinha do celular. Os valores mostrados (assinatura `r`, `s`,
`v`, digest e tempos) são os mesmos registrados em
[`docs/fase-2-assinatura-eip712.md`](docs/fase-2-assinatura-eip712.md). Carteira e chave são de
teste, sem fundos.

### Amostra 1 (08:45): primeira assinatura EIP-712 no relógio

Primeira assinatura calculada no aparelho, ainda sem envio ao servidor. A cobrança tinha `from` e `to`
zerados (o relógio aponta "≠ from!") e a curva foi montada na hora de assinar, junto com a derivação
do endereço no relógio. A assinatura foi conferida depois com o `viem`, que recuperou o endereço da
carteira de teste.

| Etapa | Tempo (ms) |
|---|---|
| 1. Chave (BLE) | 616 |
| 2. Hash EIP-712 | 187 |
| 3. Montar a curva (`new EC`) | 13.594 |
| 4. Assinar (`sign`) | 21.642 |
| 5. Derivar o endereço (`getPublic`) | 19.573 |
| **Total** | **56.046** |

| Cobrança | Assinatura | Digest e endereço | Tempos |
|---|---|---|---|
| ![Cobrança de teste com from e to zerados](docs/imagens/fase2-amostra1-1-cobranca.jpeg) | ![Assinatura v, r, s](docs/imagens/fase2-amostra1-2-assinatura.jpeg) | ![Digest e endereço](docs/imagens/fase2-amostra1-3-digest-endereco.jpeg) | ![Tempo por etapa, total 56046 ms](docs/imagens/fase2-amostra1-4-tempos.jpeg) |

### E22 (09:34): fluxo completo validado pelo servidor

O relógio buscou a cobrança com `from` = carteira do relógio e `to` = endereço de teste, montou a curva
uma vez logo depois (13.557 ms), assinou e enviou a assinatura ao `POST /validate`. O servidor
conferiu com o `viem` e devolveu **VÁLIDA ✓**, com as quatro verificações aprovadas e o digest do
servidor igual ao do relógio.

| Etapa | Tempo (ms) |
|---|---|
| 1. Chave (BLE) | 215 |
| 2. Hash EIP-712 | 170 |
| 3. Curva (já montada após buscar a cobrança) | 0 |
| 4. Assinar (`sign`) | 20.844 |
| 5. Envio ao `/validate` (BLE + HTTPS 262 ms) | 622 |
| **Total (toque → veredito)** | **22.038** |

| Validação no servidor | Assinatura | Digest e tempos | Tempos | Cobrança |
|---|---|---|---|---|
| ![VÁLIDA com as quatro verificações](docs/imagens/fase2-e22-1-validacao-servidor.jpeg) | ![Assinatura v, r, s](docs/imagens/fase2-e22-2-assinatura.jpeg) | ![Digest, endereço e tempos 1 a 3](docs/imagens/fase2-e22-3-digest-tempos.jpeg) | ![Tempos 3 a 5, total 22038 ms](docs/imagens/fase2-e22-4-tempos.jpeg) | ![Cobrança de 0.01 USDC](docs/imagens/fase2-e22-5-cobranca.jpeg) |
