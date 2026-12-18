// Tempos de cada etapa de um pagamento, medidos no servidor.
//
// O tempo HTTP medido no celular (~8,7 s na execução de 2026-12-09) junta rede, partida a frio da
// função, verificação, envio da transação e espera pela confirmação. Para separar essas partes, o
// PaymentsService abre um contexto por requisição (AsyncLocalStorage) e cada etapa registra a sua
// duração nele, inclusive as chamadas que o facilitator faz ao nó (RPC) por dentro do ExactEvmScheme.
import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";

export interface TimingEntry {
  op: string;
  ms: number;
}

/** Resumo gravado na cobrança paga e devolvido no corpo da resposta. Tudo em milissegundos. */
export interface PaymentTimings {
  /** Do início do tratamento da requisição até a resposta pronta (não inclui rede nem partida a frio). */
  totalMs: number;
  /** Decodificação do header e conferência local (sem rede). */
  localCheckMs: number;
  /** facilitator.verify: leituras do contrato e conferência da assinatura no nó. */
  verifyMs: number;
  /** facilitator.settle inteiro: reconfere, envia e espera a confirmação. */
  settleMs: number;
  /** Dentro do settle: conferências antes de enviar (leituras RPC e verifyTypedData). */
  settleChecksMs: number;
  /** Dentro do settle: montar, assinar e enviar a transação até ter o hash (writeContract). */
  submitMs: number;
  /** Dentro do settle: espera pelo recibo (inclusão num bloco). */
  confirmMs: number;
  /** Leituras e gravações no armazenamento (Upstash ou memória), somadas. */
  storeMs: number;
  /** Todas as entradas, na ordem em que terminaram. */
  entries: TimingEntry[];
}

interface Collector {
  t0: number;
  entries: TimingEntry[];
}

const context = new AsyncLocalStorage<Collector>();

/** Executa fn com um coletor de tempos próprio desta requisição; o total conta a partir daqui. */
export function withTimings<T>(fn: () => Promise<T>): Promise<T> {
  return context.run({ t0: performance.now(), entries: [] }, fn);
}

/** Mede fn e registra { op, ms } no contexto atual, mesmo se fn lançar. */
export async function timed<T>(op: string, fn: () => Promise<T> | T): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    context.getStore()?.entries.push({ op, ms: Math.round(performance.now() - t0) });
  }
}

function sum(entries: TimingEntry[], match: (op: string) => boolean): number {
  return entries.filter((e) => match(e.op)).reduce((acc, e) => acc + e.ms, 0);
}

/** Resume a requisição atual: total desde withTimings e a soma de cada tipo de etapa. */
export function summarize(): PaymentTimings {
  const c = context.getStore();
  const entries = c ? c.entries : [];
  const totalMs = c ? Math.round(performance.now() - c.t0) : 0;
  // As chamadas RPC do settle têm o prefixo "settle." (ver instrumentSigner).
  return {
    totalMs,
    localCheckMs: sum(entries, (op) => op === "local_check"),
    verifyMs: sum(entries, (op) => op === "verify"),
    settleMs: sum(entries, (op) => op === "settle"),
    settleChecksMs: sum(entries, (op) => op.startsWith("settle.rpc.")),
    submitMs: sum(entries, (op) => op === "settle.submit"),
    confirmMs: sum(entries, (op) => op === "settle.confirm"),
    storeMs: sum(entries, (op) => op.startsWith("store.")),
    entries: entries.slice(),
  };
}

/** Fase atual do facilitator ("verify" ou "settle"), para dar nome às chamadas RPC. */
const phase = new AsyncLocalStorage<string>();

export function inPhase<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return phase.run(name, fn);
}

/**
 * Envolve o signer que o ExactEvmScheme usa para que cada chamada ao nó registre o tempo:
 *   <fase>.rpc.<método>  leituras e verifyTypedData
 *   <fase>.submit        writeContract / sendTransaction (até o hash)
 *   <fase>.confirm       waitForTransactionReceipt
 */
export function instrumentSigner<S extends Record<string, any>>(signer: S): S {
  const name = (method: string) => {
    const p = phase.getStore() || "facilitator";
    if (method === "writeContract" || method === "sendTransaction") return `${p}.submit`;
    if (method === "waitForTransactionReceipt") return `${p}.confirm`;
    return `${p}.rpc.${method}`;
  };
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(signer)) {
    out[key] = typeof value === "function" ? (...args: any[]) => timed(name(key), () => value(...args)) : value;
  }
  return out as S;
}
