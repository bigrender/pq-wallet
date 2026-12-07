// Relayer for PQ vaults on EVM testnets (Base, OP and Arbitrum Sepolia). It pays the gas and cannot change
// what the owner signed: the vault checks the ML-DSA-44 signature over chain, vault, nonce, call and deadline.
//   POST /<chain>/relay  {vault, blob?, to, value, data, deadline, signature}  -> {txhash, deployTx?}
//        blob only while the vault is not deployed yet; it is deployed first (anyone may do this).
//   POST /<chain>/faucet {address} -> mints 100 tUSDC and 100 tUSDT (test tokens, no value)
// Config: JSON file in RELAY_CONFIG {state, port, chains: {<chain>: {rpc, chainId, factory, verifier, tUSDC, tUSDT}}}.
// Key: hex file `key` in $CREDENTIALS_DIRECTORY (systemd LoadCredential), never logged.
// Requesters are stored only as a salted SHA-256 of their IP address, and entries are dropped after 24 h.
import http from 'node:http';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import * as evm from '../src/evm.js';
import { signer } from './evm-tx.mjs';

const CFG = JSON.parse(readFileSync(process.env.RELAY_CONFIG, 'utf8'));
const KEY = hexToBytes(readFileSync(`${process.env.CREDENTIALS_DIRECTORY}/key`, 'utf8').trim().replace(/^0x/, ''));
const NETS = Object.fromEntries(Object.entries(CFG.chains).map(([name, c]) => {
  const rpc = evm.rpc(c.rpc);
  return [name, { ...c, name, rpc, ...signer(KEY, rpc, c.chainId) }];
}));
const DAY = 86400e3;
const LIMITS = { relay: 20, deploy: 2, faucet: 3, total: 500 }; // per requester per chain per day; total per day
const hex = (b) => '0x' + bytesToHex(b);
const bytes = (h, max) => { if (typeof h !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(h) || h.length > 2 + 2 * max) throw new Error('bad hex'); return hexToBytes(h.slice(2)); };
const uint = (s) => { if (typeof s !== 'string' || !/^[0-9]{1,78}$/.test(s)) throw new Error('bad number'); return BigInt(s); };

// --- limits
let state;
try { state = JSON.parse(readFileSync(CFG.state, 'utf8')); } catch { state = { salt: bytesToHex(randomBytes(16)), hits: [] }; }
function allow(ip, net, kind, key) {
  const now = Date.now(), k = `${net.name}:${kind}`;
  state.hits = state.hits.filter((h) => now - h.t < DAY);
  const who = createHash('sha256').update(state.salt + ip).digest('hex');
  if (state.hits.length >= LIMITS.total) throw Object.assign(new Error('daily limit reached, try again tomorrow'), { code: 429 });
  if (state.hits.filter((h) => h.w === who && h.k === k).length >= LIMITS[kind]) throw Object.assign(new Error('limit reached, try again tomorrow'), { code: 429 });
  if (key && state.hits.some((h) => h.k === k && h.a === key)) throw Object.assign(new Error('this address already got test tokens in the last 24 hours'), { code: 429 });
  return () => { state.hits.push({ t: now, w: who, k, a: key }); writeFileSync(CFG.state + '.tmp', JSON.stringify(state)); renameSync(CFG.state + '.tmp', CFG.state); };
}

// Refuse new work before the key runs dry, with a message the wallet can show (a half-done deploy helps no one).
async function fuel(net) {
  const [bal, price] = await Promise.all([net.rpc.balance(net.address), net.rpc.call('eth_gasPrice', [])]);
  if (bal < 6_200_000n * BigInt(price) * 2n) { // vault deploy + first send, twice over for price swings and L1 data fees
    console.log(`${net.name}: relayer balance low (${bal} wei)`);
    throw Object.assign(new Error(`${net.name} test gas is used up for now. Pick another network, or try again tomorrow.`), { code: 503 });
  }
}

async function relay(b, ip, net) {
  await fuel(net);
  const { rpc, send, receipt } = net;
  if (!evm.isAddress(b.vault) || !evm.isAddress(b.to)) throw new Error('bad address');
  const signature = bytes(b.signature, 2420), data = bytes(b.data ?? '0x', 4096), value = uint(b.value), deadline = uint(b.deadline);
  if (signature.length !== 2420) throw new Error('not an ML-DSA-44 signature');
  if (deadline > BigInt(Math.floor(Date.now() / 1000) + 3600)) throw new Error('deadline more than an hour away');
  let deployTx;
  if (!(await rpc.deployed(b.vault))) {
    const blob = bytes(b.blob, 20545);
    if (evm.vaultAddress({ factory: net.factory, verifier: net.verifier, blob }).vault !== evm.checksum(b.vault)) throw new Error('blob does not belong to this vault');
    const done = allow(ip, net, 'deploy');
    deployTx = await send(net.factory, evm.deployCalldata(blob));
    done();
    await receipt(deployTx);
    // a load-balanced RPC node may not have the new code yet; estimating against it would give a call to an
    // empty account (~100k gas) and the vault call would run out of gas on chain
    for (let i = 0; i < 30 && !(await rpc.deployed(b.vault)); i++) await new Promise((ok) => setTimeout(ok, 1000));
  }
  const done = allow(ip, net, 'relay');
  const txhash = await send(b.vault, evm.executeCalldata({ to: b.to, value, data, deadline, signature }), { minGas: 1_200_000n }); // ML-DSA-44 verify alone is ~1.2M
  done();
  return { txhash, deployTx };
}

async function faucet(b, ip, net) {
  if (!evm.isAddress(b.address)) throw new Error('not a 0x address');
  const done = allow(ip, net, 'faucet', evm.checksum(b.address));
  await fuel(net);
  const mint = (token) => { const d = evm.erc20Transfer(b.address, 100_000_000n); d.set(keccak_256(new TextEncoder().encode('mint(address,uint256)')).slice(0, 4)); return net.send(token, d); };
  const txs = [await mint(net.tUSDC), await mint(net.tUSDT)];
  done();
  return { txhash: txs[1], amount: '100 tUSDC + 100 tUSDT' };
}

http.createServer((req, res) => {
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'OPTIONS') return reply(204, {});
  const [, chain, action] = /^\/(\w+)\/(relay|faucet)$/.exec(req.url) ?? [];
  const net = Object.hasOwn(NETS, chain ?? '') ? NETS[chain] : null, route = { relay, faucet }[action];
  if (req.method !== 'POST' || !net || !route) return reply(404, { error: 'not found' });
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 65536) req.destroy(); });
  req.on('end', async () => {
    try {
      const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
      reply(200, await route(JSON.parse(body), ip, net));
    } catch (e) {
      reply(e.code === 429 || e.code === 503 ? e.code : 400, { error: String(e.message).slice(0, 200) });
    }
  });
}).listen(CFG.port ?? 1319, '127.0.0.1');
for (const n of Object.values(NETS)) console.log(`relayer ${n.address} on ${n.name} ${CFG.chains[n.name].rpc}`); // the address only, never the key
