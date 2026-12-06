// Browser wallet: create / restore / unlock, show address and balance, review and send.
// The phrase is kept only encrypted (src/vault.js) in localStorage; the key lives in memory while unlocked.
import { account, newMnemonic, isMnemonic, sendDoc, signTx, rest, looksAlike, isAddress } from '../src/cosmos.js';
import { seal, open } from '../src/vault.js';

// On localhost: the chain from spike/chain/init.sh. Anywhere else: the public testnet (fee = 400k gas x 0.01stake).
const NET = location.hostname === 'localhost'
  ? { name: 'Local test chain', api: 'http://localhost:1317', prefix: 'cosmos', denom: 'stake', fee: '0', faucet: '' }
  : { name: 'pqnet-1 · post-quantum testnet', api: 'https://testnet-api.shieldagent.net', prefix: 'cosmos', denom: 'stake', fee: '4000', faucet: 'https://testnet-api.shieldagent.net/faucet' };
const KEY = 'pqw.vault', SEEN = 'pqw.recipients', IDLE_MS = 10 * 60 * 1000;
const $ = (id) => document.getElementById(id);
const api = rest(NET.api);
let acc = null, pending = null, idle = 0, fresh = '';

function show(id) {
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== id;
  for (const e of document.querySelectorAll('.err')) e.textContent = '';
}
const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } finally { btn.disabled = false; } };
const seen = () => JSON.parse(localStorage.getItem(SEEN) || '[]');
// first and last 6 characters in bold: the parts a hurried reader checks
const marked = (a) => { const p = NET.prefix.length + 1; return `${a.slice(0, p)}<b>${a.slice(p, p + 6)}</b>${a.slice(p + 6, -6)}<b>${a.slice(-6)}</b>`; };

function lock() {
  acc?.wipe(); acc = null; pending = null;
  show(localStorage.getItem(KEY) ? 'unlock' : 'intro');
}
const poke = () => { clearTimeout(idle); if (acc) idle = setTimeout(lock, IDLE_MS); };
['click', 'keydown'].forEach((e) => addEventListener(e, poke));

async function save(words, pass, pass2, err) {
  if (pass !== pass2) return (err.textContent = 'The passwords do not match.');
  if (!isMnemonic(words)) return (err.textContent = 'That is not a valid recovery phrase.');
  try { localStorage.setItem(KEY, JSON.stringify(await seal(words.trim().split(/\s+/).join(' '), pass))); }
  catch (e) { return (err.textContent = e.message); }
  enter(words);
}

function enter(words) {
  acc = account(words, { prefix: NET.prefix });
  fresh = '';
  $('words').textContent = ''; $('r-words').value = ''; for (const i of document.querySelectorAll('input[type=password]')) i.value = '';
  $('addr').textContent = acc.address;
  show('main'); poke(); balance();
}

async function balance() {
  $('bal').textContent = '…';
  try {
    const b = (await api.balances(acc.address)).find((x) => x.denom === NET.denom);
    $('bal').textContent = `${b ? b.amount : 0} ${NET.denom}`;
  } catch { $('bal').textContent = 'Network unreachable'; }
}

$('net').textContent = NET.name;
$('go-create').onclick = () => {
  fresh = newMnemonic();
  $('words').replaceChildren(...fresh.split(' ').map((w) => Object.assign(document.createElement('li'), { textContent: w })));
  $('wrote').checked = false; show('create');
};
$('go-restore').onclick = () => show('restore');
$('wrote').onchange = () => ($('c-err').textContent = '');
for (const b of document.querySelectorAll('.back')) b.onclick = () => { fresh = ''; $('words').textContent = ''; show('intro'); };
for (const b of document.querySelectorAll('.back-main')) b.onclick = () => { pending = null; show('main'); balance(); };

$('c-save').onclick = (e) => busy(e.target, async () => {
  if (!$('wrote').checked) return ($('c-err').textContent = 'Write the 24 words on paper first.');
  await save(fresh, $('c-pass').value, $('c-pass2').value, $('c-err'));
});
$('r-save').onclick = (e) => busy(e.target, () => save($('r-words').value, $('r-pass').value, $('r-pass2').value, $('r-err')));
$('u-go').onclick = (e) => busy(e.target, async () => {
  try { enter(await open(JSON.parse(localStorage.getItem(KEY)), $('u-pass').value)); }
  catch (x) { $('u-err').textContent = x.message; }
});
$('u-pass').onkeydown = (e) => e.key === 'Enter' && $('u-go').click();
// two clicks instead of a browser dialog
$('u-forget').onclick = (e) => {
  if (e.target.dataset.armed) { localStorage.removeItem(KEY); localStorage.removeItem(SEEN); delete e.target.dataset.armed; e.target.textContent = 'Remove wallet from this browser'; show('intro'); return; }
  e.target.dataset.armed = '1'; e.target.textContent = 'Click again: the wallet is gone unless you have the 24 words';
};
$('copy').onclick = () => navigator.clipboard.writeText(acc.address);
$('faucet').hidden = !NET.faucet;
$('faucet').onclick = (e) => busy(e.target, async () => {
  $('f-msg').textContent = 'Asking the faucet…';
  try {
    const r = await fetch(NET.faucet, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: acc.address }) });
    const j = await r.json();
    $('f-msg').textContent = j.txhash ? `Sent ${j.amount}. It shows up in a few seconds.` : j.error || `Faucet error ${r.status}`;
    if (j.txhash) setTimeout(balance, 6000);
  } catch { $('f-msg').textContent = 'Faucet unreachable.'; }
});
$('refresh').onclick = balance;
$('lock').onclick = lock;

$('review-go').onclick = (e) => busy(e.target, async () => {
  const to = $('to').value.trim(), amount = $('amount').value.trim();
  if (!isAddress(to, NET.prefix)) return ($('s-err').textContent = `Not a valid ${NET.prefix}1… address (check every character).`);
  if (!/^[1-9][0-9]*$/.test(amount)) return ($('s-err').textContent = 'Enter a whole number.');
  if (to === acc.address) return ($('s-err').textContent = 'That is your own address.');
  let info, chainId;
  try { [info, chainId] = await Promise.all([api.accountInfo(acc.address), api.chainId()]); }
  catch { return ($('s-err').textContent = 'Network unreachable.'); }
  if (!info) return ($('s-err').textContent = 'This address has no funds on the chain yet.');
  pending = sendDoc({ acc, to, amount, denom: NET.denom, chainId, accountNumber: info.account_number, sequence: info.sequence, feeAmount: NET.fee });
  pending.to = to;
  const twin = seen().find((s) => looksAlike(s, to, `${NET.prefix}1`));
  $('lookalike').hidden = !twin;
  if (twin) $('lookalike').innerHTML = `<strong>This address looks like one you sent to before, but it is different.</strong><br>Before: <span class="addr">${marked(twin)}</span><br>Scammers send tiny transfers from lookalike addresses so you copy theirs from your history.`;
  $('v-to').innerHTML = marked(to);
  $('v-amount').textContent = `${amount} ${NET.denom}`;
  $('v-fee').textContent = `${NET.fee} ${NET.denom}`;
  $('v-chain').textContent = chainId;
  show('review');
});

$('sign').onclick = (e) => busy(e.target, async () => {
  const { to } = pending;
  const facts = (rows) => $('res-facts').replaceChildren(...rows.map(([k, v]) => {
    const tr = document.createElement('tr');
    tr.append(Object.assign(document.createElement('th'), { textContent: k }), Object.assign(document.createElement('td'), { textContent: v, className: 'addr' }));
    return tr;
  }));
  try {
    const tx = signTx(acc, pending);
    pending = null;
    const res = await api.broadcast(tx);
    if (res.code) throw new Error(res.raw_log);
    let done = null;
    for (let i = 0; i < 20 && !done; i++) { await new Promise((ok) => setTimeout(ok, 800)); done = await api.tx(res.txhash); }
    if (!done) throw new Error(`Sent but not seen in a block yet. Hash ${res.txhash}`);
    if (done.code) throw new Error(done.raw_log);
    localStorage.setItem(SEEN, JSON.stringify([...new Set([to, ...seen()])].slice(0, 50)));
    $('res-title').textContent = 'Sent with a post-quantum signature';
    facts([['Transaction', done.txhash], ['Block', done.height], ['Gas used', done.gas_used], ['Size', `${tx.length} bytes`]]);
  } catch (x) {
    $('res-title').textContent = 'Not sent';
    facts([['Reason', x.message]]);
  }
  show('result');
});

lock();
