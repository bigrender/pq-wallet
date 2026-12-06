// End to end on a local anvil chain: deploy verifier + factory + test tokens, derive an ML-DSA-44
// account in JS, fund its vault before it exists, then deploy it and send ETH and tUSDT with
// signatures made in JS. Needs foundry (anvil, forge) and python3.  node test/evm-e2e.mjs
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { bytesToHex } from '@noble/hashes/utils.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import * as evm from '../src/evm.js';

const PORT = 8546, URL = `http://127.0.0.1:${PORT}`;
const PATH = `${process.env.HOME}/.foundry/bin:${process.env.PATH}`; // CI puts foundry on PATH already
const [FUNDER, RELAYER] = ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', '0x70997970C51812dc3A010C7d01b50e0d17dc79C8']; // anvil's public test accounts
const BOB = '0x000000000000000000000000000000000000b0b0';
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const hex = (b) => '0x' + bytesToHex(b);
const mint = (to, amount) => { // TestToken.mint(to, amount): transfer's arguments under another selector
  const d = evm.erc20Transfer(to, amount);
  d.set(keccak_256(new TextEncoder().encode('mint(address,uint256)')).slice(0, 4));
  return d;
};

const anvil = spawn('anvil', ['--port', String(PORT), '--silent', '--code-size-limit', '24576'], { env: { ...process.env, PATH } });
try {
  const rpc = evm.rpc(URL);
  for (let i = 0; ; i++) { try { await rpc.chainId(); break; } catch { if (i > 50) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 100)); } }

  const out = execFileSync('forge', ['script', 'script/Deploy.s.sol', '--rpc-url', URL, '--broadcast', '--unlocked', '--sender', FUNDER],
    { cwd: new globalThis.URL('../evm/', import.meta.url).pathname, env: { ...process.env, PATH } }).toString();
  const at = Object.fromEntries([...out.matchAll(/^\s+(helper|verifier|factory|tUSDC|tUSDT) (0x[0-9a-fA-F]{40})$/gm)].map((m) => [m[1], m[2]]));
  assert.equal(Object.keys(at).length, 5, 'deploy script printed 5 addresses');

  const send = async (from, to, data = new Uint8Array(0), value = 0n, gas = 10_000_000n) => {
    const tx = await rpc.call('eth_sendTransaction', [{ from, to, data: hex(data), value: '0x' + value.toString(16), gas: '0x' + gas.toString(16) }]);
    let r;
    for (let i = 0; !(r = await rpc.call('eth_getTransactionReceipt', [tx])); i++) {
      if (i > 100) throw new Error('not mined');
      await new Promise((ok) => setTimeout(ok, 50));
    }
    return { status: r.status, gas: BigInt(r.gasUsed) };
  };

  // 1. account and counterfactual vault address, computed in JS and by the factory
  const acc = evm.evmAccount(WORDS);
  const blob = evm.pkBlob(acc.publicKey);
  const { vault } = evm.vaultAddress({ factory: at.factory, verifier: at.verifier, blob });
  assert.equal(await rpc.factoryVault(at.factory, blob), vault, 'JS vault address = factory.addresses(blob)');
  assert.equal(await rpc.deployed(vault), false);

  // 2. funds arrive before the vault exists
  await send(FUNDER, vault, new Uint8Array(0), 10n ** 18n);
  await send(FUNDER, at.tUSDT, mint(vault, 500_000_000n));
  assert.equal(await rpc.tokenBalance(at.tUSDT, vault), 500_000_000n);

  // 3. the relayer deploys it (anyone can)
  const dep = await send(RELAYER, at.factory, evm.deployCalldata(blob));
  assert.equal(dep.status, '0x1', 'factory.deploy');
  assert.equal(await rpc.deployed(vault), true);

  // 4. owner signs in JS, relayer submits: 0.3 ETH, then 123.45 tUSDT
  const chainId = await rpc.chainId();
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const sendSigned = async (to, value, data) => {
    const nonce = await rpc.nonce(vault);
    const signature = acc.sign(evm.executeDigest({ chainId, vault, nonce, to, value, data, deadline }));
    assert.equal(signature.length, 2420);
    return { call: evm.executeCalldata({ to, value, data, deadline, signature }), signature };
  };
  const ethTx = await sendSigned(BOB, 3n * 10n ** 17n, new Uint8Array(0));
  const r1 = await send(RELAYER, vault, ethTx.call);
  assert.equal(r1.status, '0x1', 'execute ETH');
  assert.equal(await rpc.balance(BOB), 3n * 10n ** 17n);

  const tokenData = evm.erc20Transfer(BOB, 123_450_000n);
  const tokTx = await sendSigned(at.tUSDT, 0n, tokenData);
  const r2 = await send(RELAYER, vault, tokTx.call);
  assert.equal(r2.status, '0x1', 'execute tUSDT');
  assert.equal(await rpc.tokenBalance(at.tUSDT, BOB), 123_450_000n);
  assert.equal(await rpc.nonce(vault), 2n);

  // 5. replay and a flipped signature byte are refused
  const replay = await send(RELAYER, vault, tokTx.call);
  assert.equal(replay.status, '0x0', 'replayed signature must fail');
  const fresh = await sendSigned(at.tUSDT, 0n, tokenData);
  fresh.signature[500] ^= 1;
  const bad = await send(RELAYER, vault, evm.executeCalldata({ to: at.tUSDT, value: 0n, data: tokenData, deadline, signature: fresh.signature }));
  assert.equal(bad.status, '0x0', 'tampered signature must fail');
  assert.equal(await rpc.tokenBalance(at.tUSDT, BOB), 123_450_000n);

  console.log(`ok  vault ${vault}`);
  console.log(`    deploy (key blob + vault) ${dep.gas} gas, ETH send ${r1.gas} gas, tUSDT send ${r2.gas} gas`);
} finally {
  anvil.kill();
}
