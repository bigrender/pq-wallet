// EIP-1559 transactions from one secp256k1 key (the testnet relayer / deployer), one at a time.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils.js';
import { checksum } from '../src/evm.js';

const hex = (b) => '0x' + bytesToHex(b);
const int = (n) => { let h = BigInt(n).toString(16); if (h === '0') return new Uint8Array(0); if (h.length % 2) h = '0' + h; return hexToBytes(h); };
const head = (n, off) => { if (n < 56) return Uint8Array.of(off + n); const l = int(n); return concatBytes(Uint8Array.of(off + 55 + l.length), l); };
export const rlp = (x) => {
  if (Array.isArray(x)) { const body = concatBytes(...x.map(rlp)); return concatBytes(head(body.length, 0xc0), body); }
  return x.length === 1 && x[0] < 0x80 ? x : concatBytes(head(x.length, 0x80), x);
};

/** send(to or null to create, data, {maxGas, minGas, value}) -> tx hash. Estimates first, so a call that would revert is never sent. */
export function signer(key, rpc, chainId) {
  const address = checksum(hex(keccak_256(secp256k1.getPublicKey(key, false).slice(1)).slice(12)));
  let queue = Promise.resolve(); // ponytail: one key, one tx at a time; a nonce manager if throughput ever matters
  let used = -1n; // last nonce sent: a load-balanced RPC node may lag and report an older one
  async function sendNow(to, data, maxGas, minGas, value) {
    const est = BigInt(await rpc.call('eth_estimateGas', [{ from: address, ...(to ? { to } : {}), data: hex(data), value: '0x' + value.toString(16) }]));
    if (est > maxGas) throw new Error('too much gas');
    if (est < minGas) throw new Error('the network has not caught up yet, try again in a few seconds'); // estimated on a lagging node
    const [nonce, block, tip] = await Promise.all([
      rpc.call('eth_getTransactionCount', [address, 'pending']), rpc.call('eth_getBlockByNumber', ['latest', false]), rpc.call('eth_maxPriorityFeePerGas', []),
    ]);
    const n = BigInt(nonce) > used ? BigInt(nonce) : used + 1n;
    const fields = [int(chainId), int(n), int(tip), int(BigInt(block.baseFeePerGas) * 2n + BigInt(tip)), int((est * 12n) / 10n),
      to ? hexToBytes(to.slice(2)) : new Uint8Array(0), int(value), data, []];
    const sig = secp256k1.sign(keccak_256(concatBytes(Uint8Array.of(2), rlp(fields))), key, { prehash: false, format: 'recovered' });
    const raw = concatBytes(Uint8Array.of(2), rlp([...fields, int(sig[0]), int(hex(sig.slice(1, 33))), int(hex(sig.slice(33)))]));
    const txhash = await rpc.call('eth_sendRawTransaction', [hex(raw)]);
    used = n;
    return txhash;
  }
  const send = (to, data, { maxGas = 6_000_000n, minGas = 0n, value = 0n } = {}) => { const p = queue.then(() => sendNow(to, data, maxGas, minGas, value)); queue = p.catch(() => {}); return p; };
  const receipt = async (txhash, seconds = 60) => {
    for (let i = 0; i < seconds; i++) {
      const r = await rpc.call('eth_getTransactionReceipt', [txhash]);
      if (r) { if (r.status !== '0x1') throw new Error(`transaction failed: ${txhash}`); return r; }
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    throw new Error('not mined yet, try again in a minute');
  };
  return { address, send, receipt };
}
