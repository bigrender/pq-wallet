// One-time deployment of the PQ vault stack to an EVM testnet, with the relayer's key.
//   KEY_FILE=/etc/pqnet-base/key RPC=https://sepolia.base.org node base-deploy.mjs address
//   KEY_FILE=... RPC=... node base-deploy.mjs deploy base-artifacts.json   -> addresses as JSON on stdout
//   KEY_FILE=... RPC=<Ethereum Sepolia> node base-deploy.mjs bridge <wei>  -> same address on Base Sepolia
// base-artifacts.json comes from `npm run evm:artifacts` (same build as src/evm-vault-code.js).
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils.js';
import { rpc as evmRpc, checksum } from '../src/evm.js';
import { signer } from './evm-tx.mjs';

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
if (process.argv[2] === 'bridge') { // Base's L1StandardBridge on Ethereum Sepolia (docs.base.org, Base contracts); credits the sender on Base Sepolia
  if (chainId !== 11155111n) throw new Error('bridge runs on Ethereum Sepolia');
  const r = await s.receipt(await s.send('0xfd0Bf71F60660E2f608ed56e1659C450eB113120', new Uint8Array(0), { value: BigInt(process.argv[3]) }), 300);
  console.log(`bridged ${process.argv[3]} wei in ${r.transactionHash}`);
  process.exit(0);
}
const art = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const word = (a) => concatBytes(new Uint8Array(12), bytes(a));
const create = async (name, code) => {
  const r = await s.receipt(await s.send(null, code, { maxGas: 12_000_000n }));
  console.error(`${name} ${r.contractAddress} gas ${BigInt(r.gasUsed)}`);
  return checksum(r.contractAddress);
};
const helper = await create('helper', bytes(art.helperInit));
if (bytesToHex(keccak_256(bytes(await rpc.call('eth_getCode', [helper, 'latest'])))) !== F1600_CODEHASH) throw new Error('helper code hash');
const verifier = await create('verifier', concatBytes(bytes(art.verifier), word(helper)));
const factory = await create('factory', concatBytes(bytes(art.factory), word(verifier)));
const tUSDC = await create('tUSDC', bytes(art.tUSDC));
const tUSDT = await create('tUSDT', bytes(art.tUSDT));
console.log(JSON.stringify({ chainId: Number(chainId), helper, verifier, factory, tUSDC, tUSDT }));
