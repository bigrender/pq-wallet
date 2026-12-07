// Real Chrome against the built wallet, the local v0.55.2 chain and a local EVM chain with the relayer:
// create shows 24 words; restore the funded test phrase; send on Cosmos; get test tokens and send tUSDC
// from the Base vault (deployed on the way). Needs: python3 -m http.server 8815 -d web, the chain from
// spike/chain/init.sh, and foundry (anvil and the relayer are started here on 8546 and 1319).
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startEvm, startRelayer } from './evm-local.mjs';
import { evmAccount, pkBlob, vaultAddress } from '../src/evm.js';

const evmStack = await startEvm(8546);
const relayer = await startRelayer(evmStack, 1319);
process.on('exit', () => { relayer.stop(); evmStack.stop(); });
assert.equal(evmStack.at.factory, '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0', 'web/app.js expects the factory at this address on a fresh anvil');

const URL = 'http://localhost:8815/';
const VAL = process.env.TO || 'cosmos16jcjl6d73dnv3sk7qwdl05qs3d6sjmazk5lsun';
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// the chain answers 404 while a sent tx is not yet in a block; that is expected. A missing wallet file is not.
page.on('response', (r) => r.status() >= 400 && r.url().startsWith(URL) && errors.push(`${r.status()} ${r.url()}`));
page.on('console', (m) => m.type() === 'error' && !m.text().includes('Failed to load resource') && errors.push(m.text()));
await page.goto(URL);
// exactly one screen must be visible at a time (a CSS rule once overrode [hidden] and showed all of them)
const onlyVisible = async (id) => {
  const vis = await page.evaluate(() => [...document.querySelectorAll('main > section')].filter((s) => s.offsetParent !== null).map((s) => s.id));
  assert.deepEqual(vis, [id]);
};
await onlyVisible('intro');
await page.screenshot({ path: '/tmp/pqw-1-intro.png', fullPage: true });

await page.click('#go-create');
assert.equal(await page.locator('#words li').count(), 24);
await onlyVisible('create');
await page.click('#c-save');
assert.match(await page.textContent('#c-err'), /paper first/);
await page.check('#wrote');
await page.fill('#c-pass', 'test password 123'); await page.fill('#c-pass2', 'test password 123');
await page.screenshot({ path: '/tmp/pqw-2-create.png', fullPage: true });
await page.click('#c-save');
await page.waitForSelector('#main:not([hidden])', { timeout: 20000 });
const vault = await page.evaluate(() => localStorage.getItem('pqw.vault'));
assert.ok(vault && !/ [a-z]+ [a-z]+ /.test(vault), 'vault must not hold the phrase in clear');
assert.equal(await page.locator('#words li').count(), 0, 'phrase removed from the page');

await page.click('#lock');
await page.waitForSelector('#unlock:not([hidden])');
await page.fill('#u-pass', 'wrong password!!'); await page.click('#u-go');
await page.waitForFunction(() => document.getElementById('u-err').textContent.includes('wrong'));
await page.click('#u-forget'); await page.click('#u-forget');
await page.waitForSelector('#intro:not([hidden])');

await page.click('#go-restore');
await page.fill('#r-words', 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
await page.fill('#r-pass', 'test password 123'); await page.fill('#r-pass2', 'test password 123');
await page.click('#r-save');
await page.waitForSelector('#main:not([hidden])', { timeout: 20000 });
assert.equal(await page.textContent('#addr'), 'cosmos1lvscj0p3939wz8es7z3n9n566ugpcan7yqkyyl');
await onlyVisible('main');
await page.waitForFunction(() => /^[\d,]+$/.test(document.getElementById('bal').textContent));
const before = await page.textContent('#bal');

await page.fill('#to', VAL.slice(0, -1) + (VAL.endsWith('n') ? 'm' : 'n')); await page.fill('#amount', '1000');
await page.click('#review-go');
assert.match(await page.textContent('#s-err'), /Not a valid/);
await page.fill('#to', VAL);
await page.click('#review-go');
await page.waitForSelector('#review:not([hidden])');
await onlyVisible('review');
await page.screenshot({ path: '/tmp/pqw-4-review.png', fullPage: true });
await page.click('#sign');
await page.waitForSelector('#result:not([hidden])', { timeout: 30000 });
await onlyVisible('result');
await page.screenshot({ path: '/tmp/pqw-5-result.png', fullPage: true });
assert.equal(await page.textContent('#res-title'), 'Sent with a post-quantum signature', await page.textContent('#res-facts'));
await page.click('#result .back-main');
await page.waitForFunction((b) => /^[\d,]+$/.test(document.getElementById('bal').textContent) && document.getElementById('bal').textContent !== b, before, { timeout: 15000 });
await page.screenshot({ path: '/tmp/pqw-3-main.png', fullPage: true });
assert.match(await page.textContent('#act li:first-child'), /Sent 1000 stake.*to cosmos16jc/);
// receive: the address as text and QR, for both accounts
await page.click('#go-receive');
await onlyVisible('receive');
assert.equal(await page.textContent('#rx-addr'), 'cosmos1lvscj0p3939wz8es7z3n9n566ugpcan7yqkyyl');
assert.match(await page.getAttribute('#rx-qr path', 'd'), /^M\d+ \d+h1v1h-1z/);
await page.screenshot({ path: '/tmp/pqw-9-receive.png', fullPage: true });
await page.click('#rx-evm');
assert.equal(await page.textContent('#rx-addr'), await page.textContent('#vault'));
await page.click('#receive .back-main');
await onlyVisible('main');

// Base vault: the address JS derives, test tokens from the relayer, a tUSDC send that deploys the vault on the way
const MN = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const { factory, verifier } = evmStack.at;
assert.equal(await page.textContent('#vault'), vaultAddress({ factory, verifier, blob: pkBlob(evmAccount(MN).publicKey) }).vault);
await page.waitForFunction(() => /Not deployed yet/.test(document.getElementById('b-state').textContent));
await page.click('#b-faucet');
await page.waitForFunction(() => document.getElementById('b-usdc').textContent === '100' && document.getElementById('b-usdt').textContent === '100', null, { timeout: 20000 });
await page.selectOption('#asset', 'tUSDC');
await page.fill('#to', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'); await page.fill('#amount', '12.5'); // last letter's case breaks the checksum
await page.click('#review-go');
assert.match(await page.textContent('#s-err'), /Not a valid 0x/);
await page.fill('#to', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
await page.click('#review-go');
await page.waitForSelector('#review:not([hidden])');
assert.match(await page.textContent('#v-sig'), /ML-DSA-44/);
assert.equal(await page.textContent('#v-amount'), '12.5 tUSDC');
await page.screenshot({ path: '/tmp/pqw-6-base-review.png', fullPage: true });
await page.click('#sign');
await page.waitForSelector('#result:not([hidden])', { timeout: 60000 });
assert.equal(await page.textContent('#res-title'), 'Sent with a post-quantum signature', await page.textContent('#res-facts'));
assert.match(await page.textContent('#res-facts'), /Vault deployed/);
await page.screenshot({ path: '/tmp/pqw-7-base-result.png', fullPage: true });
await page.click('#result .back-main');
await page.waitForFunction(() => document.getElementById('b-usdc').textContent === '87.5' && /deployed\./.test(document.getElementById('b-state').textContent), null, { timeout: 15000 });
await page.screenshot({ path: '/tmp/pqw-8-base-main.png', fullPage: true });
assert.match(await page.textContent('#act li:first-child'), /Sent 12\.5 tUSDC.*Local EVM chain/);
assert.match(await page.textContent('#act'), /Received 100 tUSDC/);

assert.deepEqual(errors, []);
console.log(`e2e: ok (${before} -> ${await page.textContent('#bal')} stake; vault: ${await page.textContent('#b-usdc')} tUSDC, ${await page.textContent('#b-usdt')} tUSDT)`);
await browser.close();
relayer.stop(); evmStack.stop(); // their pipes would keep node running
