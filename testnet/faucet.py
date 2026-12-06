#!/usr/bin/env python3
"""Testnet faucet for pqnet-1. POST /faucet {"address": "cosmos1..."} -> sends test coins from the `faucet` key.

Limits: one request per address per 24 h, three per requester per 24 h, 1,000 per day in total.
Requesters are stored only as a salted SHA-256 of their IP address, and old entries are dropped after 24 h.
Listens on 127.0.0.1; the Cloudflare tunnel forwards /faucet here.
"""
import hashlib, json, os, re, secrets, subprocess, threading, time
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
