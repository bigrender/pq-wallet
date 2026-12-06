// ML-DSA-44 (FIPS 204) vault accounts for EVM chains (Base first). EXPERIMENTAL, NOT AUDITED.
// The vault (evm/src/PQVault.sol) holds ETH and any ERC-20 and moves them only with an ML-DSA-44
// signature checked on-chain by Fireblocks' evm-ml-dsa-verifier. Its address is a function of the
// public key, so it can receive funds before it is deployed.
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { keccak_256, shake128, shake256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { VAULT_CREATION_CODE } from './evm-vault-code.js';

const strip = (h) => h.replace(/^0x/i, '');
const hex = (b) => '0x' + bytesToHex(b);
const u256 = (n) => hexToBytes(BigInt(n).toString(16).padStart(64, '0'));
const word = (addr) => concatBytes(new Uint8Array(12), hexToBytes(strip(addr)));
const pad32 = (b) => concatBytes(b, new Uint8Array((32 - (b.length % 32)) % 32));
const selector = (sig) => keccak_256(utf8ToBytes(sig)).slice(0, 4);

// Key: SLIP-0010's hardened-only HMAC-SHA512 chain with its own master string, path m/44'/60'/0'/0'/i'.
// No elliptic-curve key sits on the path, so breaking secp256k1 reveals nothing about this key.
const MASTER = utf8ToBytes('ShieldAgent ML-DSA-44 seed');

export function evmAccount(mnemonic, { index = 0, passphrase = '' } = {}) {
  const words = mnemonic.trim().split(/\s+/).join(' ');
  if (!validateMnemonic(words, wordlist)) throw new Error('invalid mnemonic');
  let I = hmac(sha512, MASTER, mnemonicToSeedSync(words, passphrase));
  for (const i of [44, 60, 0, 0, index]) {
    const data = new Uint8Array(37);
    data.set(I.subarray(0, 32), 1);
    new DataView(data.buffer).setUint32(33, (i | 0x80000000) >>> 0);
    const next = hmac(sha512, I.subarray(32), data);
    I.fill(0); data.fill(0);
    I = next;
  }
  const { publicKey, secretKey } = ml_dsa44.keygen(I.subarray(0, 32));
  I.fill(0);
  return {
    algo: 'ml_dsa_44',
    publicKey,
    sign: (digest) => ml_dsa44.sign(digest, secretKey, { extraEntropy: false }),
    wipe: () => secretKey.fill(0),
  };
}

// --- public-key blob: a port of evm-ml-dsa-verifier/prepare/prepare.py (checked against it in test/evm.mjs)
const Q = 8380417, N = 256;
const brv8 = (i) => parseInt(i.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
const ZETAS = Array.from({ length: N }, (_, i) => { let r = 1; for (let k = brv8(i); k; k--) r = (r * 1753) % Q; return r; });

function ntt(a) { // FIPS 204 Algorithm 41
  const w = a.slice();
  let m = 0;
  for (let len = 128; len >= 1; len >>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const z = ZETAS[++m];
      for (let j = start; j < start + len; j++) {
        const t = (z * w[j + len]) % Q;
        w[j + len] = (w[j] - t + Q) % Q;
        w[j] = (w[j] + t) % Q;
      }
    }
  }
  return w;
}

function rejNttPoly(seed) { // FIPS 204 Algorithm 30
  for (let want = 3 * N + 96; ; want *= 2) {
    const buf = shake128(seed, { dkLen: want });
    const out = [];
    for (let i = 0; i + 3 <= buf.length && out.length < N; i += 3) {
      const v = buf[i] | (buf[i + 1] << 8) | ((buf[i + 2] & 0x7f) << 16);
      if (v < Q) out.push(v);
    }
    if (out.length === N) return out;
  }
}

export function pkBlob(publicKey) {
  if (publicKey.length !== 1312) throw new Error('ML-DSA-44 public key must be 1,312 bytes');
  const blob = new Uint8Array(20545);
  const dv = new DataView(blob.buffer);
  blob.set(shake256(publicKey, { dkLen: 64 }), 1); // tr
  let off = 65;
  const put = (c) => { // 32 big-endian words, coefficient 8w+s at bit 32s of word w
    for (let w = 0; w < 32; w++) for (let s = 0; s < 8; s++) dv.setUint32(off + 32 * w + 28 - 4 * s, c[8 * w + s]);
    off += 1024;
  };
  for (let i = 0; i < 4; i++) {
    const p = publicKey.subarray(32 + 320 * i);
    const t1 = Array.from({ length: N }, (_, c) => (((p[(10 * c) >> 3] | (p[((10 * c) >> 3) + 1] << 8)) >> ((10 * c) & 7)) & 0x3ff));
    put(ntt(t1.map((c) => (c << 13) % Q)));
  }
  const rho = publicKey.subarray(0, 32);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) put(rejNttPoly(concatBytes(rho, Uint8Array.of(j, i))));
  return blob;
}

// --- addresses
export function checksum(addr) { // EIP-55
  const a = strip(addr).toLowerCase();
  const h = bytesToHex(keccak_256(utf8ToBytes(a)));
  return '0x' + [...a].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}

export function isAddress(addr) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return false;
  const body = addr.slice(2);
  return body === body.toLowerCase() || body === body.toUpperCase() || checksum(addr) === addr;
}

const create2 = (factory, initCode) =>
  checksum(hex(keccak_256(concatBytes(Uint8Array.of(0xff), hexToBytes(strip(factory)), new Uint8Array(32), keccak_256(initCode))).slice(12)));

export const blobInitCode = (blob) => concatBytes(hexToBytes('61' + blob.length.toString(16).padStart(4, '0') + '80600c6000396000f3'), blob);

/** Same as PQVaultFactory.addresses(blob). */
export function vaultAddress({ factory, verifier, blob }) {
  const pkBlobAddr = create2(factory, blobInitCode(blob));
  const vault = create2(factory, concatBytes(hexToBytes(strip(VAULT_CREATION_CODE)), word(verifier), word(pkBlobAddr)));
  return { vault, pkBlob: pkBlobAddr };
}

// --- what the owner signs, and the calls a relayer submits
const TAG = keccak_256(utf8ToBytes('ShieldAgent PQVault v1 execute'));

/** Same as PQVault.digest(to, value, data, nonce, deadline) on chain `chainId`. */
export function executeDigest({ chainId, vault, nonce, to, value, data = new Uint8Array(0), deadline }) {
  return keccak_256(concatBytes(TAG, u256(chainId), word(vault), u256(nonce), word(to), u256(value), keccak_256(data), u256(deadline)));
}

export const erc20Transfer = (to, amount) => concatBytes(selector('transfer(address,uint256)'), word(to), u256(amount));

export function executeCalldata({ to, value, data = new Uint8Array(0), deadline, signature }) {
  const dataPart = concatBytes(u256(data.length), pad32(data));
  return concatBytes(selector('execute(address,uint256,bytes,uint256,bytes)'), word(to), u256(value), u256(160), u256(deadline),
    u256(160 + dataPart.length), dataPart, u256(signature.length), pad32(signature));
}

export const deployCalldata = (blob) => concatBytes(selector('deploy(bytes)'), u256(32), u256(blob.length), pad32(blob));

// --- JSON-RPC reads
export function rpc(url) {
  let id = 0;
  const call = async (method, params) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  };
  const ethCall = (to, data) => call('eth_call', [{ to, data: hex(data) }, 'latest']);
  return {
    call,
    chainId: async () => BigInt(await call('eth_chainId', [])),
    balance: async (addr) => BigInt(await call('eth_getBalance', [addr, 'latest'])),
    deployed: async (addr) => (await call('eth_getCode', [addr, 'latest'])) !== '0x',
    nonce: async (vault) => BigInt(await ethCall(vault, selector('nonce()'))),
    tokenBalance: async (token, addr) => BigInt(await ethCall(token, concatBytes(selector('balanceOf(address)'), word(addr)))),
    factoryVault: async (factory, blob) => {
      const r = hexToBytes(strip(await ethCall(factory, concatBytes(selector('addresses(bytes)'), u256(32), u256(blob.length), pad32(blob)))));
      return checksum(hex(r.slice(12, 32)));
    },
  };
}
