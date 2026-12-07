// End to end on a local anvil chain: deploy verifier + factory + test tokens, derive an ML-DSA-44
// account in JS, fund its vault before it exists, then deploy it and send ETH and tUSDT with
// signatures made in JS. Needs foundry (anvil, forge) and python3.  node test/evm-e2e.mjs
import { startEvm, startRelayer, FUNDER } from './evm-local.mjs';
import assert from 'node:assert/strict';
import { bytesToHex } from '@noble/hashes/utils.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import * as evm from '../src/evm.js';

const PORT = 8546, URL = `http://127.0.0.1:${PORT}`;
const RELAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'; // anvil's public test account #1
const BOB = '0x000000000000000000000000000000000000b0b0';
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const hex = (b) => '0x' + bytesToHex(b);
const mint = (to, amount) => { // TestToken.mint(to, amount): transfer's arguments under another selector
  const d = evm.erc20Transfer(to, amount);
  d.set(keccak_256(new TextEncoder().encode('mint(address,uint256)')).slice(0, 4));
  return d;
};

const evmStack = await startEvm(PORT);
try {
  const rpc = evm.rpc(URL);
  const { at } = evmStack;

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

  // 6. the same through testnet/base-relay.mjs, as the wallet does it: faucet, then deploy + send in one request
  const relayer = await startRelayer(evmStack, 18319);
  try {
    const post = async (path, body) => (await fetch(`http://127.0.0.1:18319${path}`, { method: 'POST', body: JSON.stringify(body) })).json();
    const acc2 = evm.evmAccount(WORDS, { index: 1 });
    const blob2 = evm.pkBlob(acc2.publicKey);
    const v2 = evm.vaultAddress({ factory: at.factory, verifier: at.verifier, blob: blob2 }).vault;
    assert.equal((await post('/nope/faucet', { address: v2 })).error, 'not found');
    assert.equal((await post('/constructor/faucet', { address: v2 })).error, 'not found');
    const f = await post('/base/faucet', { address: v2 });
    assert.ok(f.txhash, JSON.stringify(f));
    assert.match((await post('/base/faucet', { address: v2 })).error, /already/);
    for (let i = 0; i < 50 && (await rpc.tokenBalance(at.tUSDC, v2)) === 0n; i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(await rpc.tokenBalance(at.tUSDC, v2), 100_000_000n);

    const viaRelay = async (data, withBlob) => {
      const nonce = (await rpc.deployed(v2)) ? await rpc.nonce(v2) : 0n;
      const signature = acc2.sign(evm.executeDigest({ chainId, vault: v2, nonce, to: at.tUSDC, value: 0n, data, deadline }));
      return post('/base/relay', { vault: v2, blob: withBlob ? hex(blob2) : undefined, to: at.tUSDC, value: '0', data: hex(data), deadline: String(deadline), signature: hex(signature) });
    };
    const first = await viaRelay(evm.erc20Transfer(BOB, 25_000_000n), true);
    assert.ok(first.deployTx && first.txhash, JSON.stringify(first));
    for (let i = 0; i < 50 && (await rpc.tokenBalance(at.tUSDC, BOB)) === 0n; i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(await rpc.tokenBalance(at.tUSDC, BOB), 25_000_000n, 'first send via relayer, vault deployed on the way');
    const second = await viaRelay(evm.erc20Transfer(BOB, 5_000_000n), false);
    assert.ok(second.txhash && !second.deployTx, JSON.stringify(second));
    for (let i = 0; i < 50 && (await rpc.tokenBalance(at.tUSDC, BOB)) === 25_000_000n; i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(await rpc.tokenBalance(at.tUSDC, BOB), 30_000_000n);
    const tooMuch = await viaRelay(evm.erc20Transfer(BOB, 999_000_000n), false); // reverts in the dry run, costs no gas
    assert.match(tooMuch.error, /revert|balance/i, JSON.stringify(tooMuch));
    await rpc.call('anvil_setBalance', ['0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', '0x1']); // relayer key nearly empty
    assert.match((await viaRelay(evm.erc20Transfer(BOB, 1n), false)).error, /used up/);
    console.log('ok  relayer: faucet, deploy + send in one request, second send, failing call refused before sending, stops when out of gas');
  } finally {
    relayer.stop();
  }

  console.log(`ok  vault ${vault}`);
  console.log(`    deploy (key blob + vault) ${dep.gas} gas, ETH send ${r1.gas} gas, tUSDT send ${r2.gas} gas`);
} finally {
  evmStack.stop();
}
