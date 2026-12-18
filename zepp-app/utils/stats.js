// Estatística das medições repetidas no relógio (mediana, quartis, mínimo, máximo).
// Mesma definição de quantil (interpolação linear) de invoice-server/tools/timings-report.mjs.

function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/** @param {number[]} values @returns {{n, median, p25, p75, min, max}|{n: 0}} */
export function summary(values) {
  const v = values.filter((x) => typeof x === 'number' && isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return { n: 0 }
  return {
    n: v.length,
    median: Math.round(quantile(v, 0.5)),
    p25: Math.round(quantile(v, 0.25)),
    p75: Math.round(quantile(v, 0.75)),
    min: v[0],
    max: v[v.length - 1],
  }
}

/** "mediana 21.4 s (IQR 21.2–21.6, 20.9–22.0, n=10)" em ms. */
export function describe(label, values) {
  const s = summary(values)
  if (!s.n) return label + ': sem dados'
  return label + ': med ' + s.median + ' ms (p25–p75 ' + s.p25 + '–' + s.p75 + ', ' + s.min + '–' + s.max + ', n=' + s.n + ')'
}
