// Browser wallet: create / restore / unlock, show addresses and balances, review and send.
// One phrase, two post-quantum accounts: ML-DSA-65 on the Cosmos testnet, an ML-DSA-44 vault on EVM testnets
// (Base, OP and Arbitrum Sepolia; the contracts sit at the same addresses on each, so the vault address is the same too).
// The phrase is kept only encrypted (src/vault.js) in localStorage; keys live in memory while unlocked.
import { account, newMnemonic, isMnemonic, sendDoc, signTx, rest, looksAlike, isAddress } from '../src/cosmos.js';
import { evmAccount, pkBlob, vaultAddress, executeDigest, erc20Transfer, isAddress as isEvmAddress, checksum, rpc as evmRpc } from '../src/evm.js';
import { seal, open, outdated } from '../src/vault.js';
import { qr } from '../src/qr.js';

// On localhost: the chain from spike/chain/init.sh. Anywhere else: the public testnet (fee = 400k gas x 0.01stake).
const NET = location.hostname === 'localhost'
  ? { name: 'Local test chain', api: 'http://localhost:1317', prefix: 'cosmos', denom: 'stake', fee: '0', faucet: '' }
  : { name: 'pqnet-1 · post-quantum testnet', api: 'https://testnet-api.shieldagent.net', prefix: 'cosmos', denom: 'stake', fee: '4000', faucet: 'https://testnet-api.shieldagent.net/faucet' };
// On localhost: anvil + `forge script script/Deploy.s.sol` (fixed addresses) and testnet/base-relay.mjs on 1319.
const EVM_AT = location.hostname === 'localhost'
  ? { factory: '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0', verifier: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512',
      tokens: { tUSDC: '0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9', tUSDT: '0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9' } }
  : { factory: '0x81DdfDA2e332b208C1f99ED6Ab1F9b71583220Fb', verifier: '0xb12e729bEb8E52e361C9e7250bDC8E960d8511Ba',
      tokens: { tUSDC: '0x886fd32274Ea22B12638e45Fd8fa85252a88CC85', tUSDT: '0x92347da5B04ed6ABf61541bf0E531bBEcDc77aD3' } }; // deployed 2026-12-07
const RELAY = 'https://testnet-api.shieldagent.net';
const EVMS = (location.hostname === 'localhost'
  ? [{ name: 'Local EVM chain', chainId: 31337n, rpc: 'http://localhost:8546', backup: 'http://localhost:8546', relay: 'http://localhost:1319/base', explorer: '' }]
  : [{ name: 'Base Sepolia', chainId: 84532n, rpc: 'https://sepolia.base.org', backup: 'https://base-sepolia-rpc.publicnode.com', relay: `${RELAY}/base`, explorer: 'https://sepolia.basescan.org/tx/' },
    { name: 'OP Sepolia', chainId: 11155420n, rpc: 'https://sepolia.optimism.io', backup: 'https://optimism-sepolia-rpc.publicnode.com', relay: `${RELAY}/op`, explorer: 'https://sepolia-optimism.etherscan.io/tx/' },
    { name: 'Arbitrum Sepolia', chainId: 421614n, rpc: 'https://sepolia-rollup.arbitrum.io/rpc', backup: 'https://arbitrum-sepolia-rpc.publicnode.com', relay: `${RELAY}/arb`, explorer: 'https://sepolia.arbiscan.io/tx/' }]
).map((c) => ({ ...c, ...EVM_AT }));
let BASE = EVMS[0]; // the EVM chain picked in the vault tile
const ASSETS = { stake: { chain: 'cosmos' }, ETH: { chain: 'base', dec: 18 }, tUSDC: { chain: 'base', dec: 6 }, tUSDT: { chain: 'base', dec: 6 } };
const KEY = 'pqw.vault', SEEN = 'pqw.recipients', ACT = 'pqw.activity', IDLE_MS = 10 * 60 * 1000;
const $ = (id) => document.getElementById(id);
const api = rest(NET.api);
let evmApi = evmRpc(BASE.rpc), evmAlt = evmRpc(BASE.backup);
// Public RPCs are load-balanced and a node can lag a few blocks: take the newer answer of two providers
// (a stale vault nonce would make the signature invalid), and fall back to the second when the first is down.
const freshest = async (f) => {
  const ok = (await Promise.allSettled([f(evmApi), f(evmAlt)])).filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw new Error('network unreachable');
  return ok.reduce((a, b) => (b > a ? b : a));
};
const read = async (f) => { try { return await f(evmApi); } catch { return f(evmAlt); } };
let acc = null, evmAcc = null, blob = null, vault = '', pending = null, idle = 0, fresh = '';
const hex = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const units = (s, dec) => { // "1.5" -> 1500000n for 6 decimals; null if not a positive amount with at most `dec` decimals
  const m = /^([0-9]+)(?:\.([0-9]+))?$/.exec(s);
  if (!m || (m[2] || '').length > dec) return null;
  const v = BigInt(m[1] + (m[2] || '').padEnd(dec, '0'));
  return v > 0n ? v : null;
};
const group = (s) => s.replace(/^\d+/, (i) => i.replace(/\B(?=(\d{3})+$)/g, ',')); // 10000000 -> 10,000,000
const fmt = (v, dec) => { const s = v.toString().padStart(dec + 1, '0'); const f = s.slice(-dec).replace(/0+$/, ''); return group(s.slice(0, -dec)) + (f ? '.' + f : ''); };

function show(id) {
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== id;
  for (const e of document.querySelectorAll('.err')) e.textContent = '';
  if (id === 'result') $('result').classList.toggle('ok', $('res-title').textContent.startsWith('Sent'));
}
const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } finally { btn.disabled = false; } };
const seen = () => JSON.parse(localStorage.getItem(SEEN) || '[]');
// first and last 6 characters in bold: the parts a hurried reader checks
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }; // DOM only: no HTML strings (Trusted Types)
const marked = (a) => { const p = a.startsWith('0x') ? 2 : NET.prefix.length + 1; return [a.slice(0, p), el('b', { textContent: a.slice(p, p + 6) }), a.slice(p + 6, -6), el('b', { textContent: a.slice(-6) })]; };

function lock() {
  acc?.wipe(); evmAcc?.wipe(); acc = null; evmAcc = null; blob = null; pending = null;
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
  const hue = (i) => parseInt(acc.address.slice(i, i + 3), 36) % 360; // a colour pair per account, like an identicon
  $('avatar').style.background = `linear-gradient(135deg, hsl(${hue(-3)} 85% 62%), hsl(${hue(-6)} 70% 42%))`;
  if (BASE.factory) {
    evmAcc = evmAccount(words);
    blob = pkBlob(evmAcc.publicKey);
    vault = vaultAddress({ factory: BASE.factory, verifier: BASE.verifier, blob }).vault;
    $('vault').textContent = vault;
  }
  show('main'); poke(); balance(); baseBalance();
}

async function baseBalance() {
  if (!evmAcc) return;
  for (const id of ['b-eth', 'b-usdc', 'b-usdt']) $(id).textContent = '…';
  try {
    const [eth, usdc, usdt, live] = await Promise.all([read((r) => r.balance(vault)), read((r) => r.tokenBalance(BASE.tokens.tUSDC, vault)),
      read((r) => r.tokenBalance(BASE.tokens.tUSDT, vault)), freshest((r) => r.deployed(vault))]);
    $('b-eth').textContent = fmt(eth, 18); $('b-usdc').textContent = fmt(usdc, 6); $('b-usdt').textContent = fmt(usdt, 6);
    $('b-state').textContent = live ? 'Vault deployed.' : 'Not deployed yet · it can already receive; it is created with your first send and the relayer pays the gas.';
  } catch { for (const id of ['b-eth', 'b-usdc', 'b-usdt']) $(id).textContent = '—'; $('b-state').textContent = 'Network unreachable.'; }
}

async function balance() {
  $('bal').textContent = '…';
  try {
    const b = (await api.balances(acc.address)).find((x) => x.denom === NET.denom);
    $('bal').textContent = group(b ? b.amount : '0');
  } catch { $('bal').textContent = '—'; $('f-msg').textContent = 'Network unreachable.'; }
}

function labels() {
  const picked = $('asset').value;
  $('net').textContent = BASE.factory ? `${NET.name} · ${BASE.name}` : NET.name;
  $('asset').replaceChildren(...Object.keys(ASSETS).filter((k) => BASE.factory || ASSETS[k].chain === 'cosmos').map((k) =>
    Object.assign(document.createElement('option'), { value: k, textContent: `${k} · ${ASSETS[k].chain === 'cosmos' ? NET.name : BASE.name}` })));
  if (picked) $('asset').value = picked;
}
$('base').hidden = $('vault-row').hidden = !BASE.factory;
$('b-net-l').hidden = EVMS.length < 2;
$('b-net').replaceChildren(...EVMS.map((c, i) => Object.assign(document.createElement('option'), { value: i, textContent: c.name })));
$('b-net').onchange = () => { BASE = EVMS[$('b-net').value]; evmApi = evmRpc(BASE.rpc); evmAlt = evmRpc(BASE.backup); $('b-msg').textContent = ''; labels(); baseBalance(); };
labels();
$('asset').onchange = () => ($('to').placeholder = ASSETS[$('asset').value].chain === 'base' ? '0x…' : `${NET.prefix}1…`);
$('go-create').onclick = () => {
  fresh = newMnemonic();
  $('words').replaceChildren(...fresh.split(' ').map((w) => Object.assign(document.createElement('li'), { textContent: w })));
  $('words').classList.add('blur'); $('reveal').hidden = false; // hidden until asked for: someone may be watching the screen
  $('wrote').checked = false; show('create');
};
$('go-restore').onclick = () => show('restore');
$('wrote').onchange = () => ($('c-err').textContent = '');
for (const b of document.querySelectorAll('.back')) b.onclick = () => { fresh = ''; $('words').textContent = ''; show('intro'); };
for (const b of document.querySelectorAll('.back-main')) b.onclick = () => { pending = null; show('main'); balance(); baseBalance(); };

$('c-save').onclick = (e) => busy(e.target, async () => {
  if (!$('wrote').checked) return ($('c-err').textContent = 'Write the 24 words on paper first.');
  await save(fresh, $('c-pass').value, $('c-pass2').value, $('c-err'));
});
$('r-save').onclick = (e) => busy(e.target, () => save($('r-words').value, $('r-pass').value, $('r-pass2').value, $('r-err')));
$('u-go').onclick = (e) => busy(e.target, async () => {
  try {
    const box = JSON.parse(localStorage.getItem(KEY)), words = await open(box, $('u-pass').value);
    if (outdated(box)) localStorage.setItem(KEY, JSON.stringify(await seal(words, $('u-pass').value))); // move old boxes to scrypt
    enter(words);
  }
  catch (x) { $('u-err').textContent = x.message; }
});
$('u-pass').onkeydown = (e) => e.key === 'Enter' && $('u-go').click();
// two clicks instead of a browser dialog
$('u-forget').onclick = (e) => {
  if (e.target.dataset.armed) { localStorage.removeItem(KEY); localStorage.removeItem(SEEN); localStorage.removeItem(ACT); delete e.target.dataset.armed; e.target.textContent = 'Remove wallet from this browser'; show('intro'); return; }
  e.target.dataset.armed = '1'; e.target.textContent = 'Click again: the wallet is gone unless you have the 24 words';
};
const copied = (b) => { b.classList.add('done'); setTimeout(() => b.classList.remove('done'), 1200); };
$('reveal').onclick = () => { $('words').classList.remove('blur'); $('reveal').hidden = true; };
$('copy').onclick = (e) => { const b = e.currentTarget; navigator.clipboard.writeText(acc.address).then(() => copied(b)); };
$('faucet').hidden = !NET.faucet;
$('faucet').onclick = (e) => busy(e.target, async () => {
  $('f-msg').textContent = 'Asking the faucet…';
  try {
    const r = await fetch(NET.faucet, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: acc.address }) });
    const j = await r.json();
    $('f-msg').textContent = j.txhash ? `Sent ${j.amount}. It shows up in a few seconds.` : j.error || `Faucet error ${r.status}`;
    if (j.txhash) note({ dir: 'in', title: `Received ${j.amount}`, sub: `Test coins · ${NET.name}` });
    if (j.txhash) setTimeout(balance, 6000);
  } catch { $('f-msg').textContent = 'Faucet unreachable.'; }
});
$('refresh').onclick = balance;
$('b-copy').onclick = (e) => { const b = e.currentTarget; navigator.clipboard.writeText(vault).then(() => copied(b)); };
$('b-refresh').onclick = baseBalance;
$('b-faucet').onclick = (e) => busy(e.target, async () => {
  $('b-msg').textContent = 'Asking the relayer…';
  try {
    const r = await fetch(`${BASE.relay}/faucet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: vault }) });
    const j = await r.json();
    $('b-msg').textContent = j.txhash ? `Sent ${j.amount}. It shows up in a few seconds.` : j.error || `Relayer error ${r.status}`;
    if (j.txhash) note({ dir: 'in', title: `Received ${j.amount}`, sub: `Test tokens · ${BASE.name}`, url: BASE.explorer && BASE.explorer + j.txhash });
    if (j.txhash) setTimeout(baseBalance, 5000);
  } catch { $('b-msg').textContent = 'Relayer unreachable.'; }
});
$('lock').onclick = lock;

function twinWarning(twin) {
  $('lookalike').hidden = !twin;
  if (twin) $('lookalike').replaceChildren(el('strong', { textContent: 'This address looks like one you sent to before, but it is different.' }), el('br'),
    'Before: ', el('span', { className: 'addr' }, ...marked(twin)), el('br'), 'Scammers send tiny transfers from lookalike addresses so you copy theirs from your history.');
}

async function reviewBase(asset, to, amount) {
  if (!isEvmAddress(to)) return ($('s-err').textContent = 'Not a valid 0x… address (check every character).');
  const value = units(amount, ASSETS[asset].dec);
  if (value === null) return ($('s-err').textContent = `Enter an amount, at most ${ASSETS[asset].dec} decimals.`);
  to = checksum(to);
  if (to === vault) return ($('s-err').textContent = 'That is your own address.');
  let chainId, live, nonce;
  try {
    [chainId, live] = await Promise.all([read((r) => r.chainId()), freshest((r) => r.deployed(vault))]);
    nonce = live ? await freshest((r) => r.nonce(vault)) : 0n;
  } catch { return ($('s-err').textContent = 'Network unreachable.'); }
  if (chainId !== BASE.chainId) return ($('s-err').textContent = 'The network answered with another chain id. Not signing.');
  const token = BASE.tokens[asset];
  pending = { chain: 'base', net: BASE, to, target: token || to, value: token ? 0n : value, data: token ? erc20Transfer(to, value) : new Uint8Array(0),
    chainId, live, nonce, deadline: BigInt(Math.floor(Date.now() / 1000) + 600) };
  const low = to.toLowerCase();
  twinWarning(seen().find((s) => s.startsWith('0x') && s.toLowerCase() !== low && s.slice(2, 6).toLowerCase() === low.slice(2, 6) && s.slice(-4).toLowerCase() === low.slice(-4)));
  $('v-to').replaceChildren(...marked(to));
  $('v-amount').textContent = `${amount} ${asset}`;
  $('v-fee').textContent = 'Paid by the ShieldAgent relayer (testnet). It can only submit what you signed.';
  $('v-chain').textContent = `${BASE.name} (chain id ${chainId})`;
  $('v-sig').textContent = 'ML-DSA-44, 2,420 bytes, made in this browser, checked by your vault contract';
  show('review');
}

$('review-go').onclick = (e) => busy(e.target, async () => {
  const to = $('to').value.trim(), amount = $('amount').value.trim(), asset = $('asset').value;
  if (ASSETS[asset].chain === 'base') return reviewBase(asset, to, amount);
  if (!isAddress(to, NET.prefix)) return ($('s-err').textContent = `Not a valid ${NET.prefix}1… address (check every character).`);
  if (!/^[1-9][0-9]*$/.test(amount)) return ($('s-err').textContent = 'Enter a whole number.');
  if (to === acc.address) return ($('s-err').textContent = 'That is your own address.');
  let info, chainId;
  try { [info, chainId] = await Promise.all([api.accountInfo(acc.address), api.chainId()]); }
  catch { return ($('s-err').textContent = 'Network unreachable.'); }
  if (!info) return ($('s-err').textContent = 'This address has no funds on the chain yet.');
  pending = sendDoc({ acc, to, amount, denom: NET.denom, chainId, accountNumber: info.account_number, sequence: info.sequence, feeAmount: NET.fee });
  pending.to = to;
  twinWarning(seen().find((s) => looksAlike(s, to, `${NET.prefix}1`)));
  $('v-to').replaceChildren(...marked(to));
  $('v-amount').textContent = `${amount} ${NET.denom}`;
  $('v-fee').textContent = `${NET.fee} ${NET.denom}`;
  $('v-chain').textContent = chainId;
  $('v-sig').textContent = 'ML-DSA-65, 3,309 bytes, made in this browser';
  show('review');
});

$('sign').onclick = (e) => busy(e.target, async () => {
  const { to } = pending, what = $('v-amount').textContent;
  const facts = (rows) => $('res-facts').replaceChildren(...rows.map(([k, v]) => {
    const tr = document.createElement('tr');
    const td = Object.assign(document.createElement('td'), { className: 'addr' });
    td.append(/^https:\/\//.test(v) ? Object.assign(document.createElement('a'), { href: v, textContent: v, rel: 'noopener', target: '_blank' }) : v);
    tr.append(Object.assign(document.createElement('th'), { textContent: k }), td);
    return tr;
  }));
  try {
    if (pending.chain === 'base') {
      const p = pending;
      pending = null;
      const signature = evmAcc.sign(executeDigest({ chainId: p.chainId, vault, nonce: p.nonce, to: p.target, value: p.value, data: p.data, deadline: p.deadline }));
      const r = await fetch(`${p.net.relay}/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        vault, blob: p.live ? undefined : hex(blob), to: p.target, value: String(p.value), data: hex(p.data), deadline: String(p.deadline), signature: hex(signature) }) });
      const j = await r.json();
      if (!j.txhash) throw new Error(j.error || `Relayer error ${r.status}`);
      let rc = null;
      for (let i = 0; i < 30 && !rc; i++) { await new Promise((ok) => setTimeout(ok, 1000)); rc = (await evmApi.call('eth_getTransactionReceipt', [j.txhash]).catch(() => null)) ?? (await evmAlt.call('eth_getTransactionReceipt', [j.txhash]).catch(() => null)); }
      if (!rc) throw new Error(`Sent but not seen in a block yet. Hash ${j.txhash}`);
      if (rc.status !== '0x1') throw new Error(`The vault refused it. Hash ${j.txhash}`);
      localStorage.setItem(SEEN, JSON.stringify([...new Set([to, ...seen()])].slice(0, 50)));
      note({ dir: 'out', title: `Sent ${what}`, sub: `to ${short(to)} · ${p.net.name}`, url: p.net.explorer && p.net.explorer + j.txhash });
      $('res-title').textContent = 'Sent with a post-quantum signature';
      facts([['Transaction', p.net.explorer ? p.net.explorer + j.txhash : j.txhash], ['Block', String(BigInt(rc.blockNumber))], ['Gas used', String(BigInt(rc.gasUsed))],
        ['Signature', 'ML-DSA-44, 2,420 bytes'], ...(j.deployTx ? [['Vault deployed', j.deployTx]] : [])]);
      return show('result');
    }
    const tx = signTx(acc, pending);
    pending = null;
    const res = await api.broadcast(tx);
    if (res.code) throw new Error(res.raw_log);
    let done = null;
    for (let i = 0; i < 20 && !done; i++) { await new Promise((ok) => setTimeout(ok, 800)); done = await api.tx(res.txhash); }
    if (!done) throw new Error(`Sent but not seen in a block yet. Hash ${res.txhash}`);
    if (done.code) throw new Error(done.raw_log);
    localStorage.setItem(SEEN, JSON.stringify([...new Set([to, ...seen()])].slice(0, 50)));
    note({ dir: 'out', title: `Sent ${what}`, sub: `to ${short(to)} · ${NET.name}`, url: `${NET.api}/cosmos/tx/v1beta1/txs/${done.txhash}` });
    $('res-title').textContent = 'Sent with a post-quantum signature';
    facts([['Transaction', done.txhash], ['Block', done.height], ['Gas used', done.gas_used], ['Size', `${tx.length} bytes`]]);
  } catch (x) {
    $('res-title').textContent = 'Not sent';
    facts([['Reason', x.message]]);
  }
  show('result');
});

// --- receive: the address as text and as a QR code
const short = (a) => `${a.slice(0, 10)}…${a.slice(-6)}`;
function receive(chain) {
  const a = chain === 'cosmos' ? acc.address : vault;
  $('rx-cosmos').classList.toggle('on', chain === 'cosmos'); $('rx-evm').classList.toggle('on', chain !== 'cosmos');
  $('rx-evm').hidden = !BASE.factory;
  $('rx-addr').textContent = a;
  $('rx-note').textContent = chain === 'cosmos'
    ? `Only ${NET.denom} on ${NET.name}. Coins sent from another chain or exchange are lost.`
    : `ETH or tokens on ${EVMS.map((c) => c.name).join(', ')}: the same address on each. Test assets only.`;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', qr(a).flatMap((row, y) => row.map((v, x) => (v ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join(''));
  $('rx-qr').replaceChildren(path);
  show('receive');
}
$('go-receive').onclick = () => receive('cosmos');
$('rx-cosmos').onclick = () => receive('cosmos');
$('rx-evm').onclick = () => receive('evm');
$('rx-copy').onclick = (e) => { const b = e.currentTarget; navigator.clipboard.writeText($('rx-addr').textContent).then(() => copied(b)); };
$('go-send').onclick = () => { $('to').focus(); $('to').scrollIntoView({ behavior: 'smooth', block: 'center' }); };

// --- activity: what this browser sent and asked the faucets for (kept in this browser only)
const activity = () => JSON.parse(localStorage.getItem(ACT) || '[]');
const ago = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : new Date(t).toLocaleDateString(); };
function note(e) { localStorage.setItem(ACT, JSON.stringify([{ t: Date.now(), ...e }, ...activity()].slice(0, 50))); renderActivity(); }
function renderActivity() {
  const list = activity();
  $('act-empty').hidden = list.length > 0;
  $('act').replaceChildren(...list.slice(0, 8).map((e) => {
    const li = Object.assign(document.createElement('li'), { className: `act-item ${e.dir}` });
    const ico = Object.assign(document.createElement('span'), { className: 'act-ico', textContent: e.dir === 'in' ? '↓' : '↑' });
    const body = document.createElement('div');
    body.append(Object.assign(document.createElement('p'), { className: 'act-title', textContent: e.title }),
      Object.assign(document.createElement('p'), { className: 'act-sub', textContent: `${e.sub} · ${ago(e.t)}` }));
    li.append(ico, body);
    if (e.url) li.append(Object.assign(document.createElement('a'), { href: e.url, textContent: 'View', rel: 'noopener', target: '_blank', className: 'act-link' }));
    return li;
  }));
}
renderActivity();

// which commit this page was built from: `npm run verify` rebuilds it and compares with the live files
$('build').textContent = __BUILD__;
if (!__BUILD__.endsWith('-dirty')) $('build').href = `https://github.com/bigrender/pq-wallet/tree/${__BUILD__}`;

lock();
