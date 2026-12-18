# Pagamento x402 com a chave gerada no relógio (2026-12-17)

Fotos do Amazfit Bip 6 no teste ponta a ponta de 17 de dezembro de 2026, entre 21h28 e 21h34
(horário de Brasília): a carteira é gerada no próprio relógio, recebe USDT de teste e paga uma
cobrança x402 de 0,01 USDT. O fundo das fotos foi removido; o conteúdo da tela não foi alterado.

| Arquivo | O que mostra |
|---|---|
| `01-trocar-carteira.png` | "Gerar chave" com carteira existente: pede um 2º toque para trocar |
| `02-gerando-chave-entropia.png` | 16 saídas do gerador de chaves do firmware |
| `03-montando-curva.png` | Montagem da curva secp256k1 |
| `04-calculando-endereco.png` | Cálculo do endereço (chave pública) |
| `05-carteira-gerada-menu.png` | Carteira gerada (tela principal) |
| `06-carteira-gerada-sem-cifra.png` | Endereço completo, guarda sem cifra, teste do `encryptKey` falhou |
| `07-cobranca-encontrada.png` | 1 cobrança pendente encontrada em 926 ms; curva sendo preparada |
| `08-assinando.png` | Etapa 4/5: assinando |
| `09-enviando-pagamento.png` | Etapa 5/5: enviando o pagamento |
| `10-paga.png` | PAGA ✓, hash da transação, liquidada via facilitator, HTTP 4.634 ms |
| `11-assinatura.png` | Janela restante (94 s) e assinatura EIP-712 (v, r, s) |
| `12-digest-tempos.png` | Digest e início dos tempos por etapa |
| `13-tempos.png` | Tempos: chave 47, hash 149, curva 13.545 (antes do toque), sign 20.455, pagamento 5.631, assinatura 20.813, total 26.465 ms |
| `14-cobranca-detalhes.png` | Cobrança: valor, destinatário completo, descrição, vencimento, id, janela de 120 s |

Na rede: transação `0x17c576632d21e0f5ac3840d1b315d371704dda263e5099f0c7597ff744f43337`, status
sucesso, bloco 12.359.450 da Ethereum Sepolia, 00:34:12 UTC de 2026-12-18, gás 165.366 (pago pelo
facilitator). Carteira e tokens são de teste, sem valor.

Recortes usados no artigo: `article/overleaf/figuras/chave-*.png` (02, 03, 04, 06) e
`article/overleaf/figuras/pagamento-*.png` (07, 14, 10, 13).
