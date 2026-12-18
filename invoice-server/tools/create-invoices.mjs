// Cria N cobranças iguais para a carteira do relógio, para a coleta repetida de pagamentos
// (2026-12-17). O relógio paga todas em sequência com o botão "Pagar todas".
//
//   node --env-file=../.env tools/create-invoices.mjs --payer 0x<endereço do relógio> [--count 10]
//        [--amount 10000] [--ttl 7200] [--description "Café de teste"] [--server URL]
//
// Precisa de MERCHANT_API_KEY e SERVER_URL no ambiente (ou --api-key/--server).
// Use um servidor com Upstash configurado: com o armazenamento em memória, as cobranças somem
// entre invocações da Vercel e os tempos gravados na cobrança paga se perdem.
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    server: { type: "string", default: process.env.SERVER_URL },
    "api-key": { type: "string", default: process.env.MERCHANT_API_KEY },
    payer: { type: "string" },
    count: { type: "string", default: "10" },
    amount: { type: "string", default: "10000" },
    ttl: { type: "string", default: "7200" },
    description: { type: "string", default: "Café de teste" },
    "allow-memory": { type: "boolean", default: false },
  },
});
if (!args.server || !args["api-key"] || !/^0x[0-9a-fA-F]{40}$/.test(String(args.payer))) {
  console.error("uso: node --env-file=../.env tools/create-invoices.mjs --payer 0x.. [--count 10] [--amount 10000] [--ttl 7200]");
  process.exit(2);
}
const base = args.server.replace(/\/+$/, "");
const count = Math.max(1, Math.min(50, Number(args.count) || 10));

const health = await (await fetch(base + "/health")).json().catch(() => ({}));
console.log("servidor:", base, "armazenamento:", health.store || JSON.stringify(health));
if (health.store !== "upstash" && !args["allow-memory"]) {
  console.error("o servidor não está com o Upstash (store = " + health.store + "): configure KV_REST_API_URL/TOKEN na Vercel ou passe --allow-memory");
  process.exit(1);
}

for (let i = 0; i < count; i++) {
  const res = await fetch(base + "/invoice", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${args["api-key"]}` },
    body: JSON.stringify({
      payer: args.payer.toLowerCase(),
      amount: args.amount,
      description: `${args.description} #${i + 1}`,
      ttlSeconds: Number(args.ttl),
    }),
  });
  const body = await res.json();
  if (res.status !== 201 && res.status !== 200) {
    console.error(`#${i + 1}: HTTP ${res.status}`, body);
    process.exit(1);
  }
  console.log(`#${i + 1}: ${body.invoice.id} (vence ${body.invoice.expiresAt})`);
}
