// Gera zepp-app/shared/test-wallet.js (FORA do git) com a carteira de TESTE e a URL do servidor,
// lidas do .env da raiz do repositório (PAYER_PRIVATE_KEY, PAYER_ADDRESS, SERVER_URL).
//
// Por que existe (2026-12-03): o Settings App não aparece no app Zepp do celular, então a chave e a
// URL ficam embutidas no Side Service. O arquivo gerado não é versionado porque o repositório é
// público e essa carteira é a dona do contrato USDT (com a chave, qualquer um minta e move tokens).
//
// Uso (na raiz do repositório):  node zepp-app/tools/gen-test-wallet.mjs   e depois  zeus build
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "../..");
const envPath = path.join(REPO, ".env");
const outPath = path.join(here, "../shared/test-wallet.js");

if (!existsSync(envPath)) throw new Error(`não achei ${envPath} (rode contracts/scripts/deploy.mjs antes)`);
const env = {};
for (const line of readFileSync(envPath, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
}

const key = String(env.PAYER_PRIVATE_KEY || "").trim().toLowerCase();
const url = String(env.SERVER_URL || "").trim().replace(/\/+$/, "");
if (!/^0x[0-9a-f]{64}$/.test(key)) throw new Error("PAYER_PRIVATE_KEY ausente ou inválida no .env");
if (!/^https:\/\//.test(url)) throw new Error("SERVER_URL ausente ou sem https:// no .env");

// Confere a chave contra o endereço registrado (viem do invoice-server).
const { privateKeyToAccount } = createRequire(path.join(REPO, "invoice-server/package.json"))("viem/accounts");
const address = privateKeyToAccount(key).address;
if (env.PAYER_ADDRESS && env.PAYER_ADDRESS.toLowerCase() !== address.toLowerCase()) {
  throw new Error(`a chave deriva ${address}, mas PAYER_ADDRESS no .env é ${env.PAYER_ADDRESS}`);
}

writeFileSync(
  outPath,
  `// GERADO por zepp-app/tools/gen-test-wallet.mjs a partir do .env da raiz. NÃO versionar (.gitignore).
// Carteira de TESTE embutida no Side Service (celular) enquanto o Settings App não aparece no Zepp.
// Só roda no celular: o relógio continua recebendo a chave por key.get, como na Fase 2 (D5).
// Endereço: ${address}
export const TEST_PRIVATE_KEY = '${key}'
export const TEST_SERVER_URL = '${url}'
`,
  { mode: 0o600 }
);
console.log(`✔ shared/test-wallet.js gerado: carteira ${address}, servidor ${url}`);
console.log("  agora: cd zepp-app && zeus build (e reinstalar no relógio)");
