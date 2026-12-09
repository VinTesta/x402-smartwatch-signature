var EC = require('elliptic').ec;

// Create and initialize EC context
// (better do it once and reuse it)
var ec = new EC('secp256k1');

// ---------------------------------------------------------------------------
// Chaves fixas em string (hex). SOMENTE carteira de TESTE, sem fundos.
// NÃO commitar este arquivo com chaves reais.
//
// PRIVATE_KEY: 32 bytes em hex (64 caracteres), com ou sem o prefixo "0x".
// PUBLIC_KEY:  chave pública em hex, não comprimida ("04" + x + y, 130 caracteres)
//              ou comprimida ("02"/"03" + x, 66 caracteres), com ou sem "0x".
// ---------------------------------------------------------------------------
// Preencha localmente com uma chave de TESTE (sem fundos). Não commitar a chave.
var PRIVATE_KEY = '';
var PUBLIC_KEY = '0x04cdb2ae14fd848001b860be35ccbd1b1ddeeaf12a8f59a4c9b8f04e9794bb47bd8e574481d6ddd675ecd01958aae2e0db02fba030cc54c4a6f5631bed3e016250';

function strip0x(hex) {
  return hex.indexOf('0x') === 0 ? hex.slice(2) : hex;
}

// Import private key (instead of ec.genKeyPair())
var key = ec.keyFromPrivate(strip0x(PRIVATE_KEY), 'hex');

// Import public key (no private key)
var pubKey = ec.keyFromPublic(strip0x(PUBLIC_KEY), 'hex');

// Sanity check: the public key derived from the private one must match the given one
var derivedPub = key.getPublic().encode('hex', false);
var givenPub = pubKey.getPublic().encode('hex', false);
console.log('derived public key:', derivedPub);
console.log('public key matches private key:', derivedPub === givenPub);

// Sign the message's hash (input must be an array, or a hex-string).
// Fixed 32-byte hash for now; later this will be the EIP-712 digest.
var msgHash = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

// RFC 6979 (deterministic) is elliptic's default; canonical => low-s (Ethereum)
var signature = key.sign(msgHash, { canonical: true });

console.log('r:', signature.r.toString('hex', 64));
console.log('s:', signature.s.toString('hex', 64));
console.log('recoveryParam:', signature.recoveryParam, '(v = ' + (27 + signature.recoveryParam) + ')');

// Verify with the private-key object
console.log('verify (private key obj):', key.verify(msgHash, signature));

// CHECK WITH NO PRIVATE KEY: only the public key string + { r, s } as hex strings
var sigHex = {
  r: signature.r.toString('hex', 64),
  s: signature.s.toString('hex', 64),
};
console.log('verify (public key only):', pubKey.verify(msgHash, sigHex));
