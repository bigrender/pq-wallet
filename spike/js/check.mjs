// Reads go.json from stdin: same seed -> same public key? Go signature verifies? Same deterministic signature?
// Writes js.json (noble signatures) for the Go side to verify.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { readFileSync, writeFileSync } from 'node:fs';
const hex = (b) => Buffer.from(b).toString('hex');
const un = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const rows = JSON.parse(readFileSync(0, 'utf8'));
let fail = 0;
const out = rows.map((r) => {
  const { publicKey, secretKey } = ml_dsa65.keygen(un(r.Seed));
  const samePub = hex(publicKey) === r.Pub;
  const goSigOk = ml_dsa65.verify(un(r.Sig), un(r.Msg), publicKey);
  const det = ml_dsa65.sign(un(r.Msg), secretKey, { extraEntropy: false });
  const sameSig = hex(det) === r.Sig;
  const hedged = ml_dsa65.sign(un(r.Msg), secretKey); // default randomized signing
  console.log(`seed ${r.Seed.slice(0, 8)}…: same public key ${samePub}, js verifies go sig ${goSigOk}, identical deterministic sig ${sameSig}, sizes pub ${publicKey.length} sig ${det.length}`);
  if (!samePub || !goSigOk || !sameSig) fail++;
  return { Seed: r.Seed, Pub: hex(publicKey), Msg: r.Msg, Sig: hex(hedged) };
});
writeFileSync('js.json', JSON.stringify(out));
process.exit(fail ? 1 : 0);
