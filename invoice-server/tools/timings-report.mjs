// Resume a coleta repetida (2026-12-17): mediana, quartis, mínimo, máximo e desvio-padrão de cada
// etapa, a partir de
//   1) as cobranças pagas da carteira do relógio (GET /invoice?payer=..&status=paid), que trazem
//      payment.timings gravado pelo servidor (verify, envio da transação, confirmação, ...);
//   2) opcionalmente, os registros do relógio copiados do log do `zeus bridge` (linhas
//      "[run] {...}" do "Pagar todas" e "[bench] {...}" do "Medir"), num arquivo de texto;
//   3) os recibos das transações na Ethereum Sepolia (bloco, gás, hora do bloco).
//
//   node --env-file=../.env tools/timings-report.mjs --payer 0x<relógio> [--since 2026-12-17T00:00:00Z]
//        [--watch-log log-do-bridge.txt] [--json saida.json] [--server URL] [--no-chain]
//
// A saída em JSON (--json) é a evidência bruta que vai para docs/ (sem identificadores além dos
// públicos da rede de teste: hashes de transação e endereços do contrato).
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";

const { values: args } = parseArgs({
  options: {
    server: { type: "string", default: process.env.SERVER_URL },
    payer: { type: "string" },
    since: { type: "string" },
    "watch-log": { type: "string" },
    json: { type: "string" },
    "no-chain": { type: "boolean", default: false },
    rpc: { type: "string", default: process.env.RPC_URL },
  },
});
if (!args.server || !/^0x[0-9a-fA-F]{40}$/.test(String(args.payer))) {
  console.error("uso: node --env-file=../.env tools/timings-report.mjs --payer 0x.. [--since ISO] [--watch-log arquivo] [--json saida.json]");
  process.exit(2);
}
const base = args.server.replace(/\/+$/, "");
const sinceMs = args.since ? Date.parse(args.since) : 0;

// ---------------------------------------------------------------- estatística

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function stats(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0 };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1)) : 0;
  const r = (x) => Math.round(x);
  return {
    n: v.length,
    median: r(quantile(v, 0.5)),
    p25: r(quantile(v, 0.25)),
    p75: r(quantile(v, 0.75)),
    iqr: r(quantile(v, 0.75) - quantile(v, 0.25)),
    min: v[0],
    max: v[v.length - 1],
    mean: r(mean),
    sd: r(sd),
    cv: mean ? Math.round((sd / mean) * 1000) / 10 : null, // coeficiente de variação, %
  };
}

function table(title, rows) {
  console.log("\n" + title);
  console.log("  etapa".padEnd(28) + ["n", "mediana", "p25", "p75", "IQR", "mín", "máx", "média", "dp", "CV%"].map((h) => h.padStart(8)).join(""));
  for (const [name, s] of rows) {
    if (!s.n) {
      console.log("  " + name.padEnd(26) + "       0");
      continue;
    }
    console.log(
      "  " + name.padEnd(26) + [s.n, s.median, s.p25, s.p75, s.iqr, s.min, s.max, s.mean, s.sd, s.cv].map((x) => String(x).padStart(8)).join("")
    );
  }
}

// ---------------------------------------------------------------- 1) servidor

const listed = await (await fetch(`${base}/invoice?payer=${args.payer.toLowerCase()}&status=paid&limit=50`)).json();
if (!listed.ok) {
  console.error("GET /invoice falhou:", listed);
  process.exit(1);
}
const paid = listed.invoices
  .filter((inv) => inv.payment && inv.payment.timings)
  .filter((inv) => !sinceMs || Date.parse(inv.payment.settledAt || inv.createdAt) >= sinceMs)
  .sort((a, b) => Date.parse(a.payment.settledAt) - Date.parse(b.payment.settledAt));
console.log(`servidor ${base}: ${paid.length} cobrança(s) paga(s) com tempos gravados`);

const serverFields = [
  ["total no servidor", "totalMs"],
  ["conferência local", "localCheckMs"],
  ["verify (facilitator)", "verifyMs"],
  ["settle (inteiro)", "settleMs"],
  ["  conferências do settle", "settleChecksMs"],
  ["  envio da transação", "submitMs"],
  ["  espera pela confirmação", "confirmMs"],
  ["armazenamento (Upstash)", "storeMs"],
];
const serverStats = serverFields.map(([label, key]) => [label, stats(paid.map((inv) => inv.payment.timings[key]))]);
table("Servidor (ms), por pagamento", serverStats);

// ---------------------------------------------------------------- 2) relógio

function parseTagged(text, tag) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(tag + " {");
    if (i < 0) continue;
    try {
      out.push(JSON.parse(line.slice(i + tag.length + 1)));
    } catch {
      // linha cortada no log: ignora
    }
  }
  return out;
}

let watchRuns = [];
let watchBench = [];
let watchFetch = [];
if (args["watch-log"]) {
  const text = readFileSync(args["watch-log"], "utf8");
  watchRuns = parseTagged(text, "[run]");
  watchBench = parseTagged(text, "[bench]");
  watchFetch = parseTagged(text, "[fetch]");
  // Um mesmo pagamento pode aparecer duas vezes no log (relógio e celular): fica o último por id.
  const byId = new Map(watchRuns.map((r) => [r.id, r]));
  watchRuns = [...byId.values()].filter((r) => r.httpStatus === 200);

  const step = (r, prefix) => {
    const s = (r.steps || []).find((x) => String(x.step).startsWith(prefix));
    return s ? s.ms : undefined;
  };
  table("Relógio (ms), pagamentos com HTTP 200", [
    ["buscar cobranças", stats(watchFetch.map((f) => f.ms))],
    ["decifrar a chave", stats(watchRuns.map((r) => step(r, "1 ")))],
    ["hash EIP-712", stats(watchRuns.map((r) => step(r, "2 ")))],
    ["assinatura ECDSA", stats(watchRuns.map((r) => step(r, "4 ")))],
    ["até a assinatura pronta", stats(watchRuns.map((r) => r.signMs))],
    ["HTTP celular↔servidor", stats(watchRuns.map((r) => r.httpMs))],
    ["etapa 5 (BLE + HTTP)", stats(watchRuns.map((r) => step(r, "5 ")))],
    ["total do pagamento", stats(watchRuns.map((r) => r.totalMs))],
    ["janela restante (s)", stats(watchRuns.map((r) => r.windowLeftS))],
  ]);

  if (watchBench.length) {
    const last = watchBench[watchBench.length - 1];
    table(`Bancada no relógio (ms), execução de ${last.at || "?"}`, [
      ["montar a curva", stats(last.curve || [])],
      ["hash EIP-712", stats(last.hash || [])],
      ["assinatura ECDSA", stats(last.sign || [])],
      ["decifrar a chave", stats(last.unwrap || [])],
    ]);
  }

  // Parte da rede: HTTP medido no celular menos o total medido no servidor (mesmo pagamento).
  const serverById = new Map(paid.map((inv) => [inv.id, inv.payment.timings.totalMs]));
  const overhead = watchRuns.filter((r) => serverById.has(r.id)).map((r) => r.httpMs - serverById.get(r.id));
  table("HTTP no celular − total no servidor (rede, TLS, partida a frio)", [["diferença", stats(overhead)]]);
}

// ---------------------------------------------------------------- 3) blockchain

let chain = [];
if (!args["no-chain"] && paid.length) {
  const client = createPublicClient({ chain: sepolia, transport: http(args.rpc || undefined) });
  for (const inv of paid) {
    const hash = inv.payment.transaction;
    if (!hash) continue;
    try {
      const rc = await client.getTransactionReceipt({ hash });
      const block = await client.getBlock({ blockNumber: rc.blockNumber });
      chain.push({
        id: inv.id,
        transaction: hash,
        status: rc.status,
        blockNumber: Number(rc.blockNumber),
        blockTime: new Date(Number(block.timestamp) * 1000).toISOString(),
        gasUsed: Number(rc.gasUsed),
      });
    } catch (e) {
      chain.push({ id: inv.id, transaction: hash, error: e.shortMessage || e.message });
    }
  }
  const ok = chain.filter((c) => c.status === "success");
  console.log(`\nSepolia: ${ok.length}/${chain.length} transações com status success; gás ${JSON.stringify(stats(ok.map((c) => c.gasUsed)))}`);
}

if (args.json) {
  const out = {
    geradoEm: new Date().toISOString(),
    servidor: { pagamentos: paid.length, estatisticas: Object.fromEntries(serverFields.map(([, k], i) => [k, serverStats[i][1]])) },
    pagamentos: paid.map((inv) => ({
      id: inv.id,
      createdAt: inv.createdAt,
      settledAt: inv.payment.settledAt,
      transaction: inv.payment.transaction,
      timings: inv.payment.timings,
    })),
    relogio: { pagamentos: watchRuns, bancada: watchBench, buscas: watchFetch },
    blockchain: chain,
  };
  writeFileSync(args.json, JSON.stringify(out, null, 2));
  console.log("\nJSON gravado em " + args.json);
}
