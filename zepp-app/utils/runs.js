// Registro dos pagamentos medidos no relógio (runs.json no /data do app), além do log.
// Guarda os últimos MAX registros; só tempos e resultado (sem chave nem assinatura).
import { readFileSync, writeFileSync } from '@zos/fs'

const FILE = 'runs.json'
const MAX = 40

export function readRuns() {
  try {
    const s = readFileSync({ path: FILE, options: { encoding: 'utf8' } })
    return typeof s === 'string' && s ? JSON.parse(s) : []
  } catch (e) {
    return []
  }
}

export function appendRun(run) {
  try {
    const runs = readRuns().concat([run]).slice(-MAX)
    writeFileSync({ path: FILE, data: JSON.stringify(runs), options: { encoding: 'utf8' } })
  } catch (e) {
    console.log('[runs] falha ao gravar: ' + String((e && e.message) || e))
  }
}
