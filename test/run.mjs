// node test/run.mjs            -> offline checks
// PQ_API=http://localhost:1317 node test/run.mjs  -> also sends a real transfer on a v0.55 chain
// Expected values come from the Cosmos SDK v0.55.2 code itself (spike/sdk/main.go, `simd keys add --algo ml_dsa_65 --recover`)
// and from cloudflare/circl v1.6.5, the ML-DSA implementation CometBFT uses (spike/go/main.go).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { account, sendDoc, signTx, rest, looksAlike, isMnemonic, newMnemonic, directSigner, isAddress } from '../src/cosmos.js';
import { seal, open } from '../src/vault.js';
import { SignDoc } from 'cosmjs-types/cosmos/tx/v1beta1/tx';

const MN = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const hex = (u) => Buffer.from(u).toString('hex');
const un = (h) => Uint8Array.from(Buffer.from(h, 'hex'));

// 1. same addresses as the SDK
assert.equal(account(MN).address, 'cosmos1lvscj0p3939wz8es7z3n9n566ugpcan7yqkyyl');
assert.equal(hex(account(MN).publicKey.slice(0, 16)), '18b62e9d605b1f60a550e8c8b2d8bffe');
assert.equal(account(MN, { index: 1 }).address, 'cosmos162r3n9azcczk2w4kqujnfjswdfq30qxt5jmdc5');
assert.equal(account(MN, { prefix: 'noble' }).address.slice(0, 6), 'noble1');
assert.throws(() => account('abandon abandon abandon'), /invalid mnemonic/);

// 2. same keys and signatures as circl; tampering fails
for (const v of JSON.parse(readFileSync(new URL('./circl-vectors.json', import.meta.url)))) {
  const { publicKey, secretKey } = ml_dsa65.keygen(un(v.Seed));
  assert.equal(hex(publicKey), v.Pub);
  assert.equal(hex(ml_dsa65.sign(un(v.Msg), secretKey, { extraEntropy: false })), v.Sig);
  const bad = un(v.Sig); bad[7] ^= 1;
  assert.equal(ml_dsa65.verify(bad, un(v.Msg), publicKey), false);
}

// 3. signing: the signature verifies over the SignDoc, and a different chain id breaks it
const acc = account(MN);
const doc = sendDoc({ acc, to: 'cosmos16jcjl6d73dnv3sk7qwdl05qs3d6sjmazk5lsun', amount: 1, denom: 'stake', chainId: 'pqtest', accountNumber: 1, sequence: 0 });
const signed = (await directSigner(acc).signDirect(acc.address, SignDoc.fromPartial(doc)));
const sig = Uint8Array.from(atob(signed.signature.signature), (c) => c.charCodeAt(0));
assert.equal(sig.length, 3309);
assert.ok(ml_dsa65.verify(sig, SignDoc.encode(SignDoc.fromPartial(doc)).finish(), acc.publicKey));
assert.equal(ml_dsa65.verify(sig, SignDoc.encode(SignDoc.fromPartial({ ...doc, chainId: 'other' })).finish(), acc.publicKey), false);
await assert.rejects(directSigner(acc).signDirect('cosmos1other', SignDoc.fromPartial(doc)), /unknown signer/);

// 4. vault: round trip, wrong password, short password
const box = await seal(MN, 'correct horse battery');
assert.ok(!JSON.stringify(box).includes('abandon'));
assert.equal(await open(box, 'correct horse battery'), MN);
await assert.rejects(open(box, 'wrong horse battery'), /wrong password/);
await assert.rejects(seal(MN, 'short'), /at least 12/);

// 5. helpers
assert.ok(isMnemonic(newMnemonic()) && newMnemonic().split(' ').length === 24);
assert.ok(looksAlike('cosmos1lvscj0aaaaaaaaaaaaaaaaaaaaaaaaaaaaayyl', 'cosmos1lvscj0bbbbbbbbbbbbbbbbbbbbbbbbbbbbbyyl'));
assert.ok(!looksAlike('cosmos1lvscj0p3939wz8es7z3n9n566ugpcan7yqkyyl', 'cosmos162r3n9azcczk2w4kqujnfjswdfq30qxt5jmdc5'));
assert.ok(!looksAlike(acc.address, acc.address));
assert.ok(isAddress(acc.address));
assert.ok(!isAddress(acc.address.slice(0, -1) + (acc.address.endsWith('l') ? 'm' : 'l'))); // checksum
assert.ok(!isAddress(acc.address, 'noble'));
assert.ok(!isAddress('cosmos1<script>'));
console.log('offline: ok');

// 6. live: a real transfer on a v0.55 chain
if (process.env.PQ_API) {
  const api = rest(process.env.PQ_API);
  const info = await api.accountInfo(acc.address);
  const chainId = await api.chainId();
  const tx = signTx(acc, sendDoc({ acc, to: 'cosmos16jcjl6d73dnv3sk7qwdl05qs3d6sjmazk5lsun', amount: 1, denom: 'stake', chainId, accountNumber: info.account_number, sequence: info.sequence }));
  const res = await api.broadcast(tx);
  assert.equal(res.code, 0, res.raw_log);
  let done = null;
  for (let i = 0; i < 20 && !done; i++) { await new Promise((ok) => setTimeout(ok, 700)); done = await api.tx(res.txhash); }
  assert.ok(done && done.code === 0, 'not included');
  const next = await api.accountInfo(acc.address); // fresh sequence, so only the signature can be wrong
  const bad = signTx(acc, sendDoc({ acc, to: 'cosmos16jcjl6d73dnv3sk7qwdl05qs3d6sjmazk5lsun', amount: 1, denom: 'stake', chainId, accountNumber: next.account_number, sequence: next.sequence }));
  bad[bad.length - 100] ^= 1; // inside the signature
  const rej = await api.broadcast(bad);
  assert.equal(rej.code, 4, rej.raw_log); // ErrUnauthorized: signature verification failed
  console.log(`live: ok (height ${done.height}, gas ${done.gas_used}, ${tx.length} bytes; tampered rejected with code ${rej.code})`);
}
