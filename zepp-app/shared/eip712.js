// Hash EIP-712 da autorização EIP-3009 (TransferWithAuthorization), sem BigInt.
// Extraído de page/index.js em 2026-12-17 para a bancada de medições usar exatamente o mesmo código
// do pagamento. Domínio sempre o FIXO do app (shared/config.js), nunca o que vem do celular.
import ecUtils from 'elliptic/lib/elliptic/utils.js'
import { keccak256 } from 'js-sha3'
import BN from 'bn.js'
import { EIP712_DOMAIN } from './config.js'

const DOMAIN_TYPEHASH = keccak256('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')
const TRANSFER_TYPEHASH = keccak256(
  'TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)'
)

const addr = (a) => String(a).slice(2).toLowerCase().padStart(64, '0')
const uint = (v) => new BN(String(v), 10).toString(16, 64)

/**
 * @param {{from, to, value, validAfter, validBefore, nonce}} message valores uint256 em string decimal
 * @returns {{ digest: string, domainSeparator: string, structHash: string }} hex sem "0x"
 */
export function authorizationDigest(message) {
  const nonceHex = String(message.nonce).slice(2)
  if (!/^[0-9a-f]{64}$/.test(nonceHex)) throw new Error('nonce inválido (esperado bytes32)')
  // domainSeparator = keccak256(abi.encode(typeHash, keccak(name), keccak(version), chainId, verifyingContract))
  // Cada campo ABI ocupa 32 bytes (64 hex).
  const domainSeparator = keccak256(
    ecUtils.toArray(
      DOMAIN_TYPEHASH +
        keccak256(EIP712_DOMAIN.name) +
        keccak256(EIP712_DOMAIN.version) +
        uint(EIP712_DOMAIN.chainId) +
        addr(EIP712_DOMAIN.verifyingContract),
      'hex'
    )
  )
  // hashStruct(message) = keccak256(abi.encode(typeHash, from, to, value, validAfter, validBefore, nonce))
  const structHash = keccak256(
    ecUtils.toArray(
      TRANSFER_TYPEHASH +
        addr(message.from) +
        addr(message.to) +
        uint(message.value) +
        uint(message.validAfter) +
        uint(message.validBefore) +
        nonceHex,
      'hex'
    )
  )
  // digest = keccak256(0x1901 || domainSeparator || hashStruct)
  const digest = keccak256(ecUtils.toArray('1901' + domainSeparator + structHash, 'hex'))
  return { digest, domainSeparator, structHash }
}
