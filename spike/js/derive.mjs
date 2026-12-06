// Same mnemonic -> same ML-DSA-65 key and bech32 address as Cosmos SDK v0.55.2 (crypto/hd/mldsa65.go):
// BIP39 seed -> BIP32 m/44'/118'/0'/0/i private key (32 bytes) -> ML-DSA-65 keygen seed -> sha256(pub)[:20] -> bech32.
import { mnemonicToSeedSync } from '@scure/bip39';
import { HDKey } from '@scure/bip32';
import { bech32 } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

export function account(mnemonic, index = 0, prefix = 'cosmos') {
  const seed = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(`m/44'/118'/0'/0/${index}`).privateKey;
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  const address = bech32.encode(prefix, bech32.toWords(sha256(publicKey).slice(0, 20)));
  return { address, publicKey, secretKey };
}

// check against values printed by ../sdk (real SDK code)
const want = [
  ['cosmos1lvscj0p3939wz8es7z3n9n566ugpcan7yqkyyl', '18b62e9d605b1f60a550e8c8b2d8bffe'],
  ['cosmos162r3n9azcczk2w4kqujnfjswdfq30qxt5jmdc5', '543d57f7c753bfef23a9380d3357c50d'],
];
const mn = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
let bad = 0;
want.forEach(([addr, pub16], i) => {
  const a = account(mn, i);
  const ok = a.address === addr && Buffer.from(a.publicKey.slice(0, 16)).toString('hex') === pub16;
  console.log(`index ${i}: ${a.address} ${ok ? 'MATCHES SDK' : 'MISMATCH'}`);
  if (!ok) bad++;
});
process.exit(bad);
