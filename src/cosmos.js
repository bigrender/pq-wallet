// ML-DSA-65 (FIPS 204) accounts for Cosmos SDK v0.55 chains.
// Derivation follows cosmos-sdk crypto/hd/mldsa65.go: the 32-byte BIP32 private key at m/44'/118'/0'/0/i
// is the ML-DSA-65 keygen seed. Signing follows CometBFT crypto/mldsa65: deterministic, empty context.
// Address follows crypto/keys/mldsa65/key.go: first 20 bytes of SHA-256(public key), bech32.
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import { bech32 } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { TxBody, AuthInfo, SignDoc, TxRaw } from 'cosmjs-types/cosmos/tx/v1beta1/tx';
import { MsgSend } from 'cosmjs-types/cosmos/bank/v1beta1/tx';
import { SignMode } from 'cosmjs-types/cosmos/tx/signing/v1beta1/signing';

export const PUBKEY_TYPE_URL = '/cosmos.crypto.mldsa65.PubKey';
export const newMnemonic = () => generateMnemonic(wordlist, 256);
export const isMnemonic = (m) => validateMnemonic(m.trim().split(/\s+/).join(' '), wordlist);

export function account(mnemonic, { index = 0, prefix = 'cosmos', coinType = 118, passphrase = '' } = {}) {
  const words = mnemonic.trim().split(/\s+/).join(' ');
  if (!validateMnemonic(words, wordlist)) throw new Error('invalid mnemonic');
  const seed = HDKey.fromMasterSeed(mnemonicToSeedSync(words, passphrase)).derive(`m/44'/${coinType}'/0'/0/${index}`).privateKey;
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  seed.fill(0);
  return {
    algo: 'ml_dsa_65',
    address: bech32.encode(prefix, bech32.toWords(sha256(publicKey).slice(0, 20))),
    publicKey,
    sign: (bytes) => ml_dsa65.sign(bytes, secretKey, { extraEntropy: false }),
    wipe: () => secretKey.fill(0),
  };
}

// proto `message PubKey { bytes key = 1; }`
export function pubKeyAny(publicKey) {
  const len = []; let n = publicKey.length;
  while (n > 127) { len.push((n & 127) | 128); n >>= 7; }
  len.push(n);
  return { typeUrl: PUBKEY_TYPE_URL, value: Uint8Array.from([0x0a, ...len, ...publicKey]) };
}

// Unsigned parts of a bank send, so a wallet can show them before signing.
export function sendDoc({ acc, to, amount, denom, chainId, accountNumber, sequence, gasLimit = 400000n, feeAmount = '0', memo = '' }) {
  const bodyBytes = TxBody.encode(TxBody.fromPartial({
    memo,
    messages: [{ typeUrl: '/cosmos.bank.v1beta1.MsgSend', value: MsgSend.encode(MsgSend.fromPartial({ fromAddress: acc.address, toAddress: to, amount: [{ denom, amount: String(amount) }] })).finish() }],
  })).finish();
  const authInfoBytes = AuthInfo.encode(AuthInfo.fromPartial({
    signerInfos: [{ publicKey: pubKeyAny(acc.publicKey), modeInfo: { single: { mode: SignMode.SIGN_MODE_DIRECT } }, sequence: BigInt(sequence) }],
    fee: { amount: feeAmount === '0' ? [] : [{ denom, amount: String(feeAmount) }], gasLimit: BigInt(gasLimit) },
  })).finish();
  return { bodyBytes, authInfoBytes, chainId, accountNumber: BigInt(accountNumber) };
}

export function signTx(acc, doc) {
  const signature = acc.sign(SignDoc.encode(SignDoc.fromPartial(doc)).finish());
  return TxRaw.encode(TxRaw.fromPartial({ bodyBytes: doc.bodyBytes, authInfoBytes: doc.authInfoBytes, signatures: [signature] })).finish();
}

// CosmJS OfflineDirectSigner shape, for apps that build their own transactions.
export function directSigner(acc) {
  const b64 = (u) => btoa(String.fromCharCode(...u));
  return {
    getAccounts: async () => [{ address: acc.address, algo: acc.algo, pubkey: acc.publicKey }],
    signDirect: async (signerAddress, signDoc) => {
      if (signerAddress !== acc.address) throw new Error('unknown signer');
      const signature = acc.sign(SignDoc.encode(signDoc).finish());
      return { signed: signDoc, signature: { pub_key: { type: 'cometbft/PubKeyMlDsa65', value: b64(acc.publicKey) }, signature: b64(signature) } };
    },
  };
}

// Minimal REST client (cosmos-sdk API server).
export function rest(api) {
  const get = async (path) => {
    const r = await fetch(api + path);
    if (!r.ok && r.status !== 404) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json();
  };
  return {
    accountInfo: async (address) => (await get(`/cosmos/auth/v1beta1/account_info/${address}`)).info || null,
    balances: async (address) => (await get(`/cosmos/bank/v1beta1/balances/${address}`)).balances || [],
    chainId: async () => (await get('/cosmos/base/tendermint/v1beta1/node_info')).default_node_info.network,
    tx: async (hash) => (await get(`/cosmos/tx/v1beta1/txs/${hash}`)).tx_response || null,
    broadcast: async (txBytes) => {
      const r = await fetch(api + '/cosmos/tx/v1beta1/txs', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tx_bytes: btoa(String.fromCharCode(...txBytes)), mode: 'BROADCAST_MODE_SYNC' }),
      });
      const j = await r.json();
      if (!j.tx_response) throw new Error(j.message || `broadcast: HTTP ${r.status}`);
      return j.tx_response;
    },
  };
}

export function isAddress(addr, prefix = 'cosmos') {
  try { const d = bech32.decode(addr), n = bech32.fromWords(d.words).length; return d.prefix === prefix && (n === 20 || n === 32); } // 32: module accounts
  catch { return false; }
}

// Two different addresses a reader could take for the same one (same start and end), as in address poisoning.
export function looksAlike(a, b, prefix = 'cosmos1') {
  if (a === b) return false;
  const x = a.slice(prefix.length), y = b.slice(prefix.length);
  let head = 0, tail = 0;
  while (head < x.length && x[head] === y[head]) head++;
  while (tail < x.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  return (head >= 3 && tail >= 3) || head >= 6 || tail >= 6;
}
