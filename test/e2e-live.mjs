// Real Chrome against the deployed wallet and the public testnets:
// new wallet -> faucet -> send to the validator -> included in a block. Uses one faucet request (EVM_ONLY=1 skips it).
// Then Base Sepolia: test tokens from the relayer, a tUSDC send that deploys the new vault on the way.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const URL = process.env.WALLET || 'https://wallet.shieldagent.net/';
const TO = 'cosmos1yc2a462wplg839fmwc87m2x69je7jey5e9mwdh'; // pqnet-1 validator account
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && !m.text().includes('Failed to load resource') && errors.push(m.text()));
await page.goto(URL);
await page.click('#go-create');
await page.check('#wrote');
await page.fill('#c-pass', 'live test password'); await page.fill('#c-pass2', 'live test password');
await page.click('#c-save');
await page.waitForSelector('#main:not([hidden])', { timeout: 20000 });
const addr = await page.textContent('#addr');
await page.waitForFunction(() => /^[\d,]+$/.test(document.getElementById('bal').textContent), null, { timeout: 15000 });
assert.equal(await page.textContent('#bal'), '0');
let hash = 'skipped';
if (!process.env.EVM_ONLY) { // the Cosmos faucet allows a few requests per IP per day
  await page.click('#faucet');
  await page.waitForFunction(() => /Sent|limit|already|error|unreachable/i.test(document.getElementById('f-msg').textContent), null, { timeout: 40000 });
  const fmsg = await page.textContent('#f-msg');
  assert.match(fmsg, /^Sent /, fmsg);
  await page.waitForFunction(() => document.getElementById('bal').textContent === '10,000,000', null, { timeout: 30000 });
  await page.screenshot({ path: '/tmp/pqw-live-main.png' });
  await page.fill('#to', TO); await page.fill('#amount', '12345');
  await page.click('#review-go');
  await page.waitForSelector('#review:not([hidden])');
  assert.equal(await page.textContent('#v-fee'), '4000 stake');
  assert.equal(await page.textContent('#v-chain'), 'pqnet-1');
  await page.click('#sign');
  await page.waitForSelector('#result:not([hidden])', { timeout: 40000 });
  await page.screenshot({ path: '/tmp/pqw-live-result.png' });
  assert.equal(await page.textContent('#res-title'), 'Sent with a post-quantum signature', await page.textContent('#res-facts'));
  hash = (await page.locator('#res-facts td').first().textContent()).trim();
  await page.click('#result .back-main');
  await page.waitForFunction(() => document.getElementById('bal').textContent === '9,983,655', null, { timeout: 20000 });
}

// Base, OP and Arbitrum Sepolia: same vault address on each; test tokens, then a tUSDC send that deploys the vault.
const vault = await page.textContent('#vault');
const done = [];
for (const net of (process.env.EVM_NETS || 'Base Sepolia,OP Sepolia,Arbitrum Sepolia').split(',')) {
  await page.selectOption('#b-net', { label: net });
  assert.equal(await page.textContent('#vault'), vault);
  await page.waitForFunction(() => /Not deployed yet/.test(document.getElementById('b-state').textContent), null, { timeout: 15000 });
  await page.click('#b-faucet');
  await page.waitForFunction(() => /^Sent /.test(document.getElementById('b-msg').textContent), null, { timeout: 60000 }).catch(async () => assert.fail(`${net}: ${await page.textContent('#b-msg')}`));
  await page.waitForFunction(() => document.getElementById('b-usdc').textContent === '100' && document.getElementById('b-usdt').textContent === '100', null, { timeout: 30000 })
    .catch(async () => { await page.click('#b-refresh'); await page.waitForFunction(() => document.getElementById('b-usdc').textContent === '100' && document.getElementById('b-usdt').textContent === '100', null, { timeout: 30000 }); });
  await page.selectOption('#asset', 'tUSDC');
  await page.fill('#to', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'); await page.fill('#amount', '12.5');
  await page.click('#review-go');
  await page.waitForSelector('#review:not([hidden])');
  assert.match(await page.textContent('#v-sig'), /ML-DSA-44/);
  assert.match(await page.textContent('#v-chain'), new RegExp(net));
  await page.click('#sign');
  await page.waitForSelector('#result:not([hidden])', { timeout: 120000 });
  await page.screenshot({ path: `/tmp/pqw-live-${net.split(' ')[0].toLowerCase()}-result.png` });
  assert.equal(await page.textContent('#res-title'), 'Sent with a post-quantum signature', `${net}: ${await page.textContent('#res-facts')}`);
  assert.match(await page.textContent('#res-facts'), /Vault deployed/);
  done.push(`${net} ${(await page.locator('#res-facts td').first().textContent()).trim()}`);
  await page.click('#result .back-main');
  await page.waitForFunction(() => document.getElementById('b-usdc').textContent === '87.5' && /deployed\./.test(document.getElementById('b-state').textContent), null, { timeout: 30000 });
}
assert.deepEqual(errors, []);
if (!process.env.EVM_ONLY) console.log(`e2e-live: Cosmos ok (${addr} got 10000000 from the faucet, sent 12345 + fee 4000, tx ${hash})`);
console.log(`e2e-live: EVM ok (vault ${vault}: test tokens, deployed, sent 12.5 tUSDC on each)\n  ${done.join('\n  ')}`);
await browser.close();
