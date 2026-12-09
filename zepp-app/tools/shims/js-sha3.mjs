// O js-sha3 é CommonJS montado em tempo de execução: o Node não enxerga o export nomeado
// "keccak256" num import ESM. O Zeus (Rollup) resolve isso no build; aqui, este substituto.
import sha3 from 'js-sha3'

export const keccak256 = sha3.keccak256
export default sha3
