// Prepara a rede de teste para os pagamentos x402 do relógio (Ethereum Sepolia):
//   1. gera as carteiras que faltarem (vendedor/facilitator) e a MERCHANT_API_KEY
//   2. faz o deploy do USDT (United States Dollar Testa), se ainda não houver contrato
//   3. confere on-chain nome, versão, casas e o DOMAIN_SEPARATOR (o domínio fixo no relógio)
//   4. minta USDT para a carteira do relógio (completa até MINT_TARGET)
//   5. dá ETH de gás ao facilitator (completa até FACILITATOR_MIN_ETH), vindo do deployer
//   6. grava tudo no .env da raiz do repositório (fora do git) e o endereço público em
//      contracts/deployments/<chainId>.json (versionado)
//
// Idempotente: rodar de novo reaproveita o contrato e só completa saldos.
// Precisa de DEPLOYER_PRIVATE_KEY no .env da raiz (carteira com ETH na Sepolia).
//
//   node scripts/deploy.mjs
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  formatUnits,
  parseEther,
  hashDomain,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const root = resolve(import.meta.dirname, "..");
const envPath = resolve(root, "../.env");
const { abi, bytecode } = JSON.parse(readFileSync(resolve(root, "artifacts/USDT.json"), "utf8"));

const TOKEN_NAME = "United States Dollar Testa";
const TOKEN_VERSION = "1";
const TOKEN_SYMBOL = "USDT";
const DECIMALS = 6;
const MINT_TARGET = 10_000n * 10n ** 6n; // 10.000 USDT para a carteira do relógio
const FACILITATOR_MIN_ETH = parseEther("0.01"); // gás das liquidações

// ---------------------------------------------------------------- .env
function readEnv(path) {
  const env = {};
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return env;
}

const SECTIONS = [
  ["Rede (Ethereum Sepolia)", ["CHAIN_ID", "RPC_URL"]],
  ["Token de pagamento: USDT (United States Dollar Testa), contrato em contracts/USDT.sol",
    ["TOKEN_ADDRESS", "TOKEN_NAME", "TOKEN_VERSION", "TOKEN_SYMBOL", "TOKEN_DECIMALS"]],
  ["Deployer: dono do contrato (minta) e quem dá o ETH de gás ao facilitator",
    ["DEPLOYER_PRIVATE_KEY", "DEPLOYER_ADDRESS"]],
  ["Pagador: carteira do relógio (vai no Settings App do Zepp). Recebe o USDT do mint; não precisa de ETH",
    ["PAYER_PRIVATE_KEY", "PAYER_ADDRESS"]],
  ["Vendedor: recebe os pagamentos (PAY_TO)", ["SELLER_PRIVATE_KEY", "SELLER_ADDRESS", "PAY_TO"]],
  ["Facilitator: verifica e liquida (paga o gás do transferWithAuthorization). Aqui, a carteira do vendedor",
    ["FACILITATOR_PRIVATE_KEY", "FACILITATOR_ADDRESS"]],
  ["Servidor (invoice-server): chave de quem cria cobranças (POST /invoice), URL pública e tópico do aviso (ntfy)",
    ["MERCHANT_API_KEY", "SERVER_URL", "NTFY_TOPIC"]],
];

function writeEnv(path, env) {
  const known = new Set(SECTIONS.flatMap(([, keys]) => keys));
  const quote = (v) => (/\s/.test(v) ? `"${v}"` : v);
  let out = "# Gerado/atualizado por contracts/scripts/deploy.mjs. NÃO versionar (está no .gitignore).\n";
  out += "# Só carteiras de TESTE. Nunca use estas chaves com valor real.\n";
  for (const [title, keys] of SECTIONS) {
    out += `\n# ${title}\n`;
    for (const k of keys) if (env[k] !== undefined) out += `${k}=${quote(String(env[k]))}\n`;
  }
  const extra = Object.keys(env).filter((k) => !known.has(k));
  if (extra.length) out += "\n# Outras\n" + extra.map((k) => `${k}=${quote(String(env[k]))}`).join("\n") + "\n";
  writeFileSync(path, out, { mode: 0o600 });
}

const env = readEnv(envPath);
if (!env.DEPLOYER_PRIVATE_KEY) throw new Error(`Defina DEPLOYER_PRIVATE_KEY em ${envPath}`);

env.CHAIN_ID ??= String(sepolia.id);
env.RPC_URL ??= "https://ethereum-sepolia-rpc.publicnode.com";
if (Number(env.CHAIN_ID) !== sepolia.id) throw new Error("este script é para a Ethereum Sepolia (CHAIN_ID 11155111)");
env.PAYER_PRIVATE_KEY ??= env.DEPLOYER_PRIVATE_KEY;
env.SELLER_PRIVATE_KEY ??= generatePrivateKey();
env.FACILITATOR_PRIVATE_KEY ??= env.SELLER_PRIVATE_KEY;
env.MERCHANT_API_KEY ??= randomBytes(32).toString("hex");
env.SERVER_URL ??= "https://smartwatch-x402-events.vercel.app";
env.NTFY_TOPIC ??= "x402-relogio-" + randomBytes(12).toString("hex"); // funciona como senha

const deployer = privateKeyToAccount(env.DEPLOYER_PRIVATE_KEY);
const payer = privateKeyToAccount(env.PAYER_PRIVATE_KEY);
const seller = privateKeyToAccount(env.SELLER_PRIVATE_KEY);
const facilitator = privateKeyToAccount(env.FACILITATOR_PRIVATE_KEY);
env.DEPLOYER_ADDRESS = deployer.address;
env.PAYER_ADDRESS = payer.address;
env.SELLER_ADDRESS = seller.address;
env.PAY_TO = seller.address;
env.FACILITATOR_ADDRESS = facilitator.address;
writeEnv(envPath, env); // grava já as chaves geradas, mesmo se algo abaixo falhar

const publicClient = createPublicClient({ chain: sepolia, transport: http(env.RPC_URL) });
const wallet = createWalletClient({ account: deployer, chain: sepolia, transport: http(env.RPC_URL) });
const explorer = (kind, value) => `https://sepolia.etherscan.io/${kind}/${value}`;
const txs = {};

console.log(`Rede: ${sepolia.name} (${sepolia.id}) via ${env.RPC_URL}`);
console.log(`Deployer ${deployer.address}: ${formatEther(await publicClient.getBalance({ address: deployer.address }))} ETH`);

// ---------------------------------------------------------------- 2. deploy
let address = env.TOKEN_ADDRESS;
const code = address ? await publicClient.getCode({ address }) : undefined;
if (code && code !== "0x") {
  console.log(`USDT já implantado em ${address}: reaproveitando`);
} else {
  const hash = await wallet.deployContract({ abi, bytecode, args: [deployer.address] });
  console.log(`deploy enviado: ${hash} (aguardando confirmação...)`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("deploy revertido");
  address = receipt.contractAddress;
  txs.deploy = { hash, block: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() };
  console.log(`✔ USDT implantado em ${address} (bloco ${receipt.blockNumber}, gás ${receipt.gasUsed})`);
}
Object.assign(env, {
  TOKEN_ADDRESS: address,
  TOKEN_NAME,
  TOKEN_VERSION,
  TOKEN_SYMBOL,
  TOKEN_DECIMALS: String(DECIMALS),
});
writeEnv(envPath, env);

// ---------------------------------------------------------------- 3. conferência on-chain
const read = (functionName, args = []) => publicClient.readContract({ address, abi, functionName, args });
const [name, version, symbol, decimals, owner, domainSeparator] = await Promise.all([
  read("name"), read("version"), read("symbol"), read("decimals"), read("owner"), read("DOMAIN_SEPARATOR"),
]);
const expectedSeparator = hashDomain({
  domain: { name: TOKEN_NAME, version: TOKEN_VERSION, chainId: sepolia.id, verifyingContract: address },
  types: {
    EIP712Domain: [
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ],
  },
});
const checks = {
  name: name === TOKEN_NAME,
  version: version === TOKEN_VERSION,
  symbol: symbol === TOKEN_SYMBOL,
  decimals: Number(decimals) === DECIMALS,
  owner: owner === deployer.address,
  domainSeparator: domainSeparator === expectedSeparator,
};
console.log("conferência on-chain:", JSON.stringify(checks));
if (!Object.values(checks).every(Boolean)) throw new Error("o contrato não bate com o esperado: " + JSON.stringify(checks));

// ---------------------------------------------------------------- 4. mint
const payerBalance = await read("balanceOf", [payer.address]);
if (payerBalance < MINT_TARGET) {
  const amount = MINT_TARGET - payerBalance;
  const hash = await wallet.writeContract({ address, abi, functionName: "mint", args: [payer.address, amount] });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("mint revertido");
  txs.mint = { hash, amount: amount.toString(), to: payer.address };
  console.log(`✔ mint de ${formatUnits(amount, DECIMALS)} USDT para o relógio ${payer.address} (${hash})`);
} else {
  console.log(`relógio já tem ${formatUnits(payerBalance, DECIMALS)} USDT`);
}

// ---------------------------------------------------------------- 5. gás do facilitator
if (facilitator.address !== deployer.address) {
  const balance = await publicClient.getBalance({ address: facilitator.address });
  if (balance < FACILITATOR_MIN_ETH) {
    const value = FACILITATOR_MIN_ETH - balance;
    const hash = await wallet.sendTransaction({ to: facilitator.address, value });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("envio de ETH ao facilitator revertido");
    txs.facilitatorGas = { hash, eth: formatEther(value), to: facilitator.address };
    console.log(`✔ ${formatEther(value)} ETH para o facilitator ${facilitator.address} (${hash})`);
  } else {
    console.log(`facilitator já tem ${formatEther(balance)} ETH`);
  }
}

// ---------------------------------------------------------------- 6. registro público
mkdirSync(resolve(root, "deployments"), { recursive: true });
const deploymentPath = resolve(root, `deployments/${sepolia.id}.json`);
const previous = existsSync(deploymentPath) ? JSON.parse(readFileSync(deploymentPath, "utf8")) : {};
writeFileSync(
  deploymentPath,
  JSON.stringify(
    {
      network: `eip155:${sepolia.id}`,
      chain: sepolia.name,
      token: { address, name: TOKEN_NAME, version: TOKEN_VERSION, symbol: TOKEN_SYMBOL, decimals: DECIMALS },
      domainSeparator,
      compiler: JSON.parse(readFileSync(resolve(root, "artifacts/USDT.json"), "utf8")).compiler,
      deployTx: (txs.deploy && txs.deploy.hash) || previous.deployTx,
      deployBlock: (txs.deploy && txs.deploy.block) || previous.deployBlock,
      explorer: explorer("address", address),
    },
    null,
    2
  ) + "\n"
);

const fmt = async (who, addr) => {
  const [eth, usdt] = await Promise.all([publicClient.getBalance({ address: addr }), read("balanceOf", [addr])]);
  return `${who.padEnd(12)} ${addr}  ${formatEther(eth)} ETH  ${formatUnits(usdt, DECIMALS)} USDT`;
};
console.log("\nSaldos:");
for (const line of await Promise.all([
  fmt("deployer", deployer.address),
  fmt("relógio", payer.address),
  fmt("vendedor", seller.address),
  ...(facilitator.address !== seller.address ? [fmt("facilitator", facilitator.address)] : []),
])) console.log("  " + line);
console.log(`\nContrato: ${explorer("address", address)}`);
console.log(`.env atualizado: ${envPath}`);
console.log(`registro público: contracts/deployments/${sepolia.id}.json`);
