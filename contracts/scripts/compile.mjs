// Compila contracts/USDT.sol com o solc em JS (mesmas versões e opções do devpira-x402) e grava
// ABI + bytecode em contracts/artifacts/USDT.json.
import solc from "solc";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const source = readFileSync(join(root, "USDT.sol"), "utf8");

function findImports(importPath) {
  for (const candidate of [join(root, "node_modules", importPath), join(root, importPath)]) {
    if (existsSync(candidate)) return { contents: readFileSync(candidate, "utf8") };
  }
  return { error: `Arquivo não encontrado: ${importPath}` };
}

const input = {
  language: "Solidity",
  sources: { "USDT.sol": { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "cancun",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
const errors = (output.errors || []).filter((e) => e.severity === "error");
for (const e of errors) console.error(e.formattedMessage);
if (errors.length) process.exit(1);

const contract = output.contracts["USDT.sol"].USDT;
mkdirSync(join(root, "artifacts"), { recursive: true });
writeFileSync(
  join(root, "artifacts/USDT.json"),
  JSON.stringify(
    { compiler: `solc ${solc.version()}`, abi: contract.abi, bytecode: `0x${contract.evm.bytecode.object}` },
    null,
    2
  ) + "\n"
);
console.log(`✔ USDT compilado com solc ${solc.version()} → contracts/artifacts/USDT.json`);
