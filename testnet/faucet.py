#!/usr/bin/env python3
"""Testnet faucet for pqnet-1. POST /faucet {"address": "cosmos1..."} -> sends test coins from the `faucet` key.

Limits: one request per address per 24 h, three per requester per 24 h, 1,000 per day in total.
Requesters are stored only as a salted SHA-256 of their IP address, and old entries are dropped after 24 h.
Listens on 127.0.0.1; the Cloudflare tunnel forwards /faucet here.
"""
import base64, hashlib, html, json, os, re, secrets, subprocess, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

HOME = '/var/lib/pqnet'
STATE = f'{HOME}/faucet.json'
SIMD = '/usr/local/bin/pqnet-simd'
AMOUNT = '10000000stake'
ADDR = re.compile(r'^cosmos1[02-9ac-hj-np-z]{38,58}$')
DAY = 86400
lock = threading.Lock()


def load():
    try:
        s = json.load(open(STATE))
    except (OSError, ValueError):
        s = {'salt': secrets.token_hex(16), 'hits': []}
    now = time.time()
    s['hits'] = [h for h in s['hits'] if now - h['t'] < DAY]
    return s


def send(address):
    cmd = [SIMD, 'tx', 'bank', 'send', 'faucet', address, AMOUNT, '--chain-id', 'pqnet-1', '--keyring-backend', 'test',
           '--home', f'{HOME}/home', '--node', 'tcp://127.0.0.1:26657', '--gas', '400000', '--gas-prices', '0.01stake', '-y', '--output', 'json']
    for _ in range(4):
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        try:
            r = json.loads(out.stdout)
        except ValueError:
            raise RuntimeError('node did not answer')
        if r.get('code') == 32:  # sequence not yet updated: the previous send is still waiting for a block
            time.sleep(2)
            continue
        if r.get('code'):
            raise RuntimeError(r.get('raw_log', 'rejected')[:200])
        return r['txhash']
    raise RuntimeError('busy, try again in a minute')


PAGE = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>pqnet-1 post-quantum testnet</title>
<style>body{margin:0;background:#18191b;color:#eff0f1;font:16px/1.6 system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:40px 24px}
.b{font:600 12px ui-monospace,monospace;letter-spacing:.14em;color:#ff4a1f}h1{font-size:28px;line-height:1.25;margin:8px 0 12px}
.s{border:1px solid #3ccf7e;border-radius:6px;padding:12px 16px;margin:16px 0}table{border-collapse:collapse;width:100%}
td{border-bottom:1px solid #34373b;padding:8px 10px;vertical-align:top}td:first-child{color:#9c9ea3;width:34%}code{font-family:ui-monospace,monospace;font-size:14px}
a{color:#ff4a1f}.w{display:inline-block;margin-top:16px;background:#ff4a1f;color:#18191b;font-weight:700;text-decoration:none;padding:10px 16px;border-radius:6px}</style>
<main><p class="b">SHIELDAGENT · TESTNET</p><h1>pqnet-1: a Cosmos testnet where everything signs with ML-DSA-65</h1>
<p>User accounts and the validator's block signatures both use ML-DSA-65 (NIST FIPS 204), a post-quantum signature. Test coins only, no value.</p>
<p class="s">{status}</p>
<table><tr><td>Chain ID</td><td><code>pqnet-1</code></td></tr><tr><td>Address prefix</td><td><code>cosmos</code></td></tr><tr><td>Coin</td><td><code>stake</code>, fee 0.01stake per gas</td></tr>
<tr><td>Latest block</td><td><code>GET /cosmos/base/tendermint/v1beta1/blocks/latest</code></td></tr><tr><td>Balance</td><td><code>GET /cosmos/bank/v1beta1/balances/{address}</code></td></tr>
<tr><td>Send a signed tx</td><td><code>POST /cosmos/tx/v1beta1/txs</code></td></tr><tr><td>Test coins</td><td><code>POST /faucet {"address": "cosmos1..."}</code>, once per address per day</td></tr></table>
<a class="w" href="https://wallet.shieldagent.net/">Open the wallet</a>
<p style="color:#9c9ea3;font-size:14px;margin-top:24px">Experimental and not audited. Run by <a href="https://shieldagent.net/">ShieldAgent</a>.</p></main></html>"""


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.send_header('access-control-allow-origin', '*')
        self.send_header('access-control-allow-headers', 'content-type')
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # status page at / (the tunnel sends only "/" here)
        if self.path not in ('/', '/index.html'):
            return self.reply(404, {'error': 'not found'})
        try:
            b = json.load(urllib.request.urlopen('http://127.0.0.1:1317/cosmos/base/tendermint/v1beta1/blocks/latest', timeout=3))['block']
            height, when = b['header']['height'], b['header']['time'][:19].replace('T', ' ') + ' UTC'
            sig = len(base64.b64decode(b['last_commit']['signatures'][0]['signature'] or ''))
            status = f'Running. Latest block <b>{html.escape(height)}</b> at {html.escape(when)}. Its commit signature is {sig:,} bytes of ML-DSA-65.'
        except Exception:
            status = 'The node is not answering right now.'
        page = PAGE.replace('{status}', status).encode()
        self.send_response(200)
        self.send_header('content-type', 'text/html; charset=utf-8')
        self.send_header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
        self.send_header('content-length', str(len(page)))
        self.end_headers()
        self.wfile.write(page)

    def do_OPTIONS(self):
        self.reply(204, {})

    def do_POST(self):
        if self.path.rstrip('/') != '/faucet':
            return self.reply(404, {'error': 'not found'})
        try:
            n = int(self.headers.get('content-length', 0))
            address = json.loads(self.rfile.read(min(n, 1024)) or b'{}').get('address', '')
        except (ValueError, AttributeError):
            return self.reply(400, {'error': 'send JSON {"address": "cosmos1..."}'})
        if not isinstance(address, str) or not ADDR.match(address):
            return self.reply(400, {'error': 'not a cosmos1... address'})
        ip = self.headers.get('cf-connecting-ip') or self.client_address[0]
        with lock:
            s = load()
            who = hashlib.sha256((s['salt'] + ip).encode()).hexdigest()
            if any(h['a'] == address for h in s['hits']):
                return self.reply(429, {'error': 'this address already got test coins in the last 24 hours'})
            if sum(h['w'] == who for h in s['hits']) >= 3 or len(s['hits']) >= 1000:
                return self.reply(429, {'error': 'limit reached, try again tomorrow'})
            try:
                txhash = send(address)
            except (RuntimeError, subprocess.TimeoutExpired) as e:
                return self.reply(503, {'error': str(e)})
            s['hits'].append({'t': time.time(), 'a': address, 'w': who})
            tmp = STATE + '.tmp'
            json.dump(s, open(tmp, 'w'))
            os.replace(tmp, STATE)
        self.reply(200, {'txhash': txhash, 'amount': AMOUNT})

    def log_message(self, fmt, *args):  # no IP addresses in logs
        pass


if __name__ == '__main__':
    HTTPServer(('127.0.0.1', 1318), Handler).serve_forever()
