// Minta USDT de teste para a carteira gerada NO RELÓGIO (2026-12-17).
//
// A chave dessa carteira nasce e fica no relógio; o computador só conhece o endereço, que aparece
// na tela do relógio depois de "Criar carteira". A carteira não precisa de ETH: quem paga o gás do
// transferWithAuthorization é o facilitator.
//
//   node scripts/mint.mjs 0x<endereço do relógio> [quantidade em USDT, padrão 100]
//
// Precisa de DEPLOYER_PRIVATE_KEY (dono do contrato) e TOKEN_ADDRESS no .env da raiz.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, createWalletClient, formatUnits, http, isAddress, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const root = resolve(import.meta.dirname, "..");
process.loadEnvFile(resolve(root, "../.env"));
const { abi } = JSON.parse(readFileSync(resolve(root, "artifacts/USDT.json"), "utf8"));

const [to, amountArg = "100"] = process.argv.slice(2);
if (!isAddress(String(to).toLowerCase())) {
  if (/^[oO]x/.test(String(to))) console.error(`endereço começa com a letra "O": use o número zero, 0x${String(to).slice(2)}`);
  console.error("uso: node scripts/mint.mjs 0x<endereço do relógio> [USDT]");
  process.exit(2);
}
const token = process.env.TOKEN_ADDRESS;
const transport = http(process.env.RPC_URL || undefined);
const account = privateKeyToAccount(process.env.DEPLOYER_PRIVATE_KEY);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ account, chain: sepolia, transport });

const amount = parseUnits(amountArg, 6);
const hash = await wallet.writeContract({ address: token, abi, functionName: "mint", args: [to, amount] });
console.log("mint enviado:", hash);
const receipt = await pub.waitForTransactionReceipt({ hash });
const balance = await pub.readContract({ address: token, abi, functionName: "balanceOf", args: [to] });
console.log(`status ${receipt.status}, bloco ${receipt.blockNumber}; saldo de ${to}: ${formatUnits(balance, 6)} USDT`);
