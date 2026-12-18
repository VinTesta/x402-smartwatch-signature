# Coleta repetida e chave no relógio (roteiro, 2026-12-17)

Roteiro da coleta pedida na avaliação de 2026-12: a chave sai do celular e passa a ser gerada e
guardada no relógio, e as medições passam a ter repetições suficientes para mediana e variação, com
o tempo do servidor separado em verificação, envio da transação e espera pela confirmação.

Os resultados brutos vão para `docs/evidencias/` (JSON gerado por `timings-report.mjs`). Hashes de
transação e o endereço do contrato são públicos na rede de teste; nada de chave, token de API ou
identificador do aparelho.

## 0. Servidor

1. Configurar o Upstash Redis no projeto da Vercel (`KV_REST_API_URL` e `KV_REST_API_TOKEN`, criadas
   pela integração da Vercel) e publicar a versão do servidor com os tempos (`src/common/timings.ts`).
2. Conferir: `GET /health` deve responder `"store": "upstash"`.

## 1. Relógio: chave

1. `cd zepp-app && zeus build && zeus bridge` → instalar. Deixar o bridge aberto e **salvar o log**.
2. Tocar em **Gerar chave** e não tocar mais no relógio (~45 s): teste do `encryptKey`, 16
   chamadas ao gerador do firmware, chave gravada (cifrada se o teste passou), curva e endereço.
   Cada etapa sai no log como `[keygen] ...`; no fim, uma linha `[keygen] {...}` com o resumo.
   Foto da tela com o endereço, o resultado do teste e os tempos.
3. Se o relógio reiniciar no meio, abrir o app: a tela mostra a etapa. Tocar em **Gerar chave** de
   novo retoma (a chave é gravada antes do endereço; uma chamada nativa que reiniciou fica
   bloqueada e a chave segue sem cifra, o que entra no artigo).
4. **Reiniciar o relógio**, abrir o app e tocar em **Gerar chave** outra vez: com a carteira já
   criada, ele só confere que a chave ainda decifra (o segredo do `encryptKey` persistiu) e mostra
   o endereço.
5. No computador: `node contracts/scripts/mint.mjs 0x<endereço> 100`.

## 2. Curva

A curva é montada uma vez por sessão do app (ao gerar a chave ou ao buscar cobranças). Para ter
mais de uma medida, fechar e abrir o app algumas vezes e tocar em **Buscar cobranças**; o tempo
aparece na tela e no log (`[curve] montada em ... ms`).

## 3. Pagamentos repetidos

1. `node --env-file=.env invoice-server/tools/create-invoices.mjs --payer 0x<endereço> --count 12`
2. No relógio: **Buscar cobranças** e depois **Pagar todas** (~40 s por pagamento). Fotos de um
   pagamento (cobrança, PAGA ✓, tempos) para a figura do artigo e foto do resumo final.
3. Se parar no meio (falha de rede, por exemplo), tocar em **Pagar todas** de novo: ele continua
   pelas que faltam.

## 4. Resumo

```bash
node --env-file=.env invoice-server/tools/timings-report.mjs --payer 0x<endereço> \
  --since <hora do início, ISO> --watch-log <log do bridge> --json docs/evidencias/coleta-2026-12.json
```

A saída traz, por etapa, n, mediana, quartis, IQR, mínimo, máximo, média, desvio-padrão e
coeficiente de variação, do relógio e do servidor, e confere as transações na Sepolia. Esses valores
substituem os `\pendente{}` do artigo (`article/overleaf/main.tex` e `tabelas/`).
