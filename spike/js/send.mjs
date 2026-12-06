// Sign a bank send with SIGN_MODE_DIRECT and broadcast it to the local v0.55.2 chain (../chain).
// node send.mjs mldsa|secp <to> <amount>   -> prints code, height, gas used, tx bytes
import { mnemonicToSeedSync } from '@scure/bip39';
import { HDKey } from '@scure/bip32';
import { bech32 } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { TxBody, AuthInfo, SignDoc, TxRaw } from 'cosmjs-types/cosmos/tx/v1beta1/tx';
import { MsgSend } from 'cosmjs-types/cosmos/bank/v1beta1/tx';
import { SignMode } from 'cosmjs-types/cosmos/tx/signing/v1beta1/signing';

const API = 'http://localhost:1317';
const CHAIN = 'pqtest';
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'; // public test mnemonic

// proto `message PubKey { bytes key = 1; }` (same shape for secp256k1 and mldsa65)
const pubKeyProto = (key) => {
  const len = []; let n = key.length;
  while (n > 127) { len.push((n & 127) | 128); n >>= 7; } len.push(n);
  return Uint8Array.from([0x0a, ...len, ...key]);
};

function signer(algo) {
  const priv = HDKey.fromMasterSeed(mnemonicToSeedSync(MNEMONIC)).derive("m/44'/118'/0'/0/0").privateKey;
  if (algo === 'mldsa') {
    const { publicKey, secretKey } = ml_dsa65.keygen(priv); // SDK crypto/hd/mldsa65.go: BIP32 key is the ML-DSA seed
    return {
      address: bech32.encode('cosmos', bech32.toWords(sha256(publicKey).slice(0, 20))),
      typeUrl: '/cosmos.crypto.mldsa65.PubKey', publicKey,
      sign: (bytes) => ml_dsa65.sign(bytes, secretKey, { extraEntropy: false }), // CometBFT: deterministic, empty context
    };
  }
  const publicKey = secp256k1.getPublicKey(priv, true);
  return {
    address: bech32.encode('cosmos', bech32.toWords(ripemd160(sha256(publicKey)))),
    typeUrl: '/cosmos.crypto.secp256k1.PubKey', publicKey,
    sign: (bytes) => secp256k1.sign(bytes, priv, { format: 'compact' }), // sha256 prehash, low-S
  };
}

const get = async (path) => (await fetch(API + path)).json();

export async function send(algo, to, amount) {
  const s = signer(algo);
  const acct = (await get(`/cosmos/auth/v1beta1/account_info/${s.address}`)).info;
  if (!acct) throw new Error(`no account ${s.address}`);
  const body = TxBody.encode(TxBody.fromPartial({
    messages: [{ typeUrl: '/cosmos.bank.v1beta1.MsgSend', value: MsgSend.encode(MsgSend.fromPartial({ fromAddress: s.address, toAddress: to, amount: [{ denom: 'stake', amount: String(amount) }] })).finish() }],
  })).finish();
  const authInfo = AuthInfo.encode(AuthInfo.fromPartial({
    signerInfos: [{ publicKey: { typeUrl: s.typeUrl, value: pubKeyProto(s.publicKey) }, modeInfo: { single: { mode: SignMode.SIGN_MODE_DIRECT } }, sequence: BigInt(acct.sequence) }],
    fee: { amount: [], gasLimit: 400000n },
  })).finish();
  const signDoc = SignDoc.encode(SignDoc.fromPartial({ bodyBytes: body, authInfoBytes: authInfo, chainId: CHAIN, accountNumber: BigInt(acct.account_number) })).finish();
  const txBytes = TxRaw.encode(TxRaw.fromPartial({ bodyBytes: body, authInfoBytes: authInfo, signatures: [s.sign(signDoc)] })).finish();
  const r = await (await fetch(API + '/cosmos/tx/v1beta1/txs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx_bytes: Buffer.from(txBytes).toString('base64'), mode: 'BROADCAST_MODE_SYNC' }) })).json();
  const hash = r.tx_response?.txhash;
  if (!hash || r.tx_response.code) return { algo, from: s.address, error: r };
  for (let i = 0; i < 20; i++) {
    await new Promise((ok) => setTimeout(ok, 700));
    const t = await get(`/cosmos/tx/v1beta1/txs/${hash}`);
    if (t.tx_response) return { algo, from: s.address, code: t.tx_response.code, height: t.tx_response.height, gasUsed: t.tx_response.gas_used, txBytes: txBytes.length, sigBytes: s.sign(signDoc).length, pubBytes: s.publicKey.length, hash };
  }
  return { algo, from: s.address, error: 'not included in time', hash };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [algo, to, amount = '1000'] = process.argv.slice(2);
  console.log(JSON.stringify(await send(algo, to, amount)));
}
