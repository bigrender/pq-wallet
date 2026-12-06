// Real Chrome against the deployed wallet and the public testnet:
// new wallet -> faucet -> send to the validator -> included in a block. Uses one faucet request.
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
await page.waitForFunction(() => /\d+ stake/.test(document.getElementById('bal').textContent), null, { timeout: 15000 });
assert.equal(await page.textContent('#bal'), '0 stake');
await page.click('#faucet');
await page.waitForFunction(() => /Sent|limit|already|error|unreachable/i.test(document.getElementById('f-msg').textContent), null, { timeout: 40000 });
const fmsg = await page.textContent('#f-msg');
assert.match(fmsg, /^Sent /, fmsg);
await page.waitForFunction(() => document.getElementById('bal').textContent === '10000000 stake', null, { timeout: 30000 });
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
const hash = (await page.locator('#res-facts td').first().textContent()).trim();
await page.click('#result .back-main');
await page.waitForFunction(() => document.getElementById('bal').textContent === '9983655 stake', null, { timeout: 20000 });
assert.deepEqual(errors, []);
console.log(`e2e-live: ok (${addr} got 10000000 from the faucet, sent 12345 + fee 4000, tx ${hash})`);
await browser.close();
