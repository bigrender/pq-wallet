// One-time deployment of the PQ vault stack to an EVM testnet, with the relayer's key.
//   KEY_FILE=/etc/pqnet-base/key RPC=https://sepolia.base.org node base-deploy.mjs address
//   KEY_FILE=... RPC=... node base-deploy.mjs deploy base-artifacts.json   -> addresses as JSON on stdout (rerun resumes)
//   KEY_FILE=... RPC=<Ethereum Sepolia> node base-deploy.mjs bridge <wei> base|op|arb  -> same address on that L2's Sepolia
// base-artifacts.json comes from `npm run evm:artifacts` (same build as src/evm-vault-code.js).
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils.js';
import { rpc as evmRpc, checksum } from '../src/evm.js';
import { signer, rlp } from './evm-tx.mjs';

const F1600_CODEHASH = '4afb4435879cdf8e50474c7aab2bc3a679caed432550ad6dba64f509309a817b';
const bytes = (h) => hexToBytes(h.trim().replace(/^0x/, ''));
const key = bytes(readFileSync(process.env.KEY_FILE, 'utf8'));
const rpc = evmRpc(process.env.RPC);
const chainId = await rpc.chainId();
const s = signer(key, rpc, chainId);
if (process.argv[2] === 'address') {
  console.log(`${s.address} balance ${await rpc.balance(s.address)} wei on chain ${chainId}`);
  process.exit(0);
}
// Official bridges on Ethereum Sepolia; each credits the same (EOA) address on the L2 testnet.
const BRIDGES = {
  base: ['0xfd0Bf71F60660E2f608ed56e1659C450eB113120', ''], // L1StandardBridge, docs.base.org Base contracts
  op: ['0xFBb0621E0B23b5478B630BD55a5f21f67730B0F1', ''], // L1StandardBridgeProxy, superchain-registry sepolia/op.toml
  arb: ['0xaAe29B0366299461418F5324a79Afc425BE5ae21', '439370b1'], // Inbox.depositEth(), arbitrum-sdk networks.ts (421614)
};
if (process.argv[2] === 'bridge') {
  if (chainId !== 11155111n) throw new Error('bridge runs on Ethereum Sepolia');
  const [to, data] = BRIDGES[process.argv[4]] ?? (() => { throw new Error('bridge to base, op or arb'); })();
  const r = await s.receipt(await s.send(to, hexToBytes(data), { value: BigInt(process.argv[3]) }), 300);
  console.log(`bridged ${process.argv[3]} wei to ${process.argv[4]} in ${r.transactionHash}`);
  process.exit(0);
}
// Contract i is created at the key's nonce i on every chain -> the same addresses everywhere, so a vault has one address.
// A step whose contract already exists is skipped, so a rerun picks up where a failed run stopped.
const art = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const word = (a) => concatBytes(new Uint8Array(12), bytes(a));
const codeAt = async (a) => { // public RPCs are load-balanced: a node can lag a few seconds behind the receipt
  for (let i = 0; i < 15; i++) { const c = await rpc.call('eth_getCode', [a, 'latest']); if (c !== '0x') return bytes(c); await new Promise((ok) => setTimeout(ok, 2000)); }
  return new Uint8Array(0);
};
let step = 0;
const create = async (name, code) => {
  const n = step++, at = checksum('0x' + bytesToHex(keccak_256(rlp([bytes(s.address), n ? Uint8Array.of(n) : new Uint8Array(0)])).slice(12)));
  if ((await rpc.call('eth_getCode', [at, 'latest'])) !== '0x') { console.error(`${name} ${at} already there`); return at; }
  if (BigInt(await rpc.call('eth_getTransactionCount', [s.address, 'latest'])) !== BigInt(n)) throw new Error(`${name} must be created at nonce ${n} to get the same address as on the other chains`);
  const r = await s.receipt(await s.send(null, code, { maxGas: 12_000_000n }));
  if (checksum(r.contractAddress) !== at) throw new Error(`${name} landed at ${r.contractAddress}, expected ${at}`);
  if (!(await codeAt(at)).length) throw new Error(`${name}: no code at ${at}`);
  console.error(`${name} ${at} gas ${BigInt(r.gasUsed)}`);
  return at;
};
const helper = await create('helper', bytes(art.helperInit));
if (bytesToHex(keccak_256(await codeAt(helper))) !== F1600_CODEHASH) throw new Error('helper code hash');
const verifier = await create('verifier', concatBytes(bytes(art.verifier), word(helper)));
const factory = await create('factory', concatBytes(bytes(art.factory), word(verifier)));
const tUSDC = await create('tUSDC', bytes(art.tUSDC));
const tUSDT = await create('tUSDT', bytes(art.tUSDT));
console.log(JSON.stringify({ chainId: Number(chainId), helper, verifier, factory, tUSDC, tUSDT }));
