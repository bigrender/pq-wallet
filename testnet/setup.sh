#!/bin/sh
# Single-validator Cosmos SDK v0.55.2 testnet where accounts AND validator consensus keys are ML-DSA-65.
# usage: setup.sh <simd binary> <home dir> <api port> <rpc port> <p2p port> <grpc port>
# Everything listens on 127.0.0.1 only. Keys use the "test" keyring (unencrypted, test value only).
set -e
S=$1; H=$2; API=$3; RPC=$4; P2P=$5; GRPC=$6
CHAIN=pqnet-1
K="--keyring-backend test --home $H"
$S init pq-node --chain-id $CHAIN --consensus-key-algo ml_dsa_65 --home $H >/dev/null 2>&1
$S keys add validator --algo ml_dsa_65 $K >/dev/null 2>&1
$S keys add faucet --algo ml_dsa_65 $K >/dev/null 2>&1
$S genesis add-genesis-account validator 1000000000000stake $K
$S genesis add-genesis-account faucet 1000000000000stake $K
python3 - "$H/config/genesis.json" <<'P'
import json, sys
p = sys.argv[1]; g = json.load(open(p))
g["consensus"]["params"]["validator"]["pub_key_types"] = ["ml_dsa_65"]
json.dump(g, open(p, "w"), indent=1)
P
$S genesis gentx validator 500000000000stake --chain-id $CHAIN $K >/dev/null 2>&1
$S genesis collect-gentxs --home $H >/dev/null 2>&1
python3 - "$H/config" "$API" "$RPC" "$P2P" "$GRPC" <<'P'
import re, sys
d, api, rpc, p2p, grpc = sys.argv[1:]
def edit(path, section, key, value):
    s = open(path).read()
    m = re.search(r'(?m)^\[' + re.escape(section) + r'\]\s*$', s) if section else None
    start = m.end() if m else 0
    nxt = re.search(r'(?m)^\[', s[start:])
    end = start + nxt.start() if nxt and section else (start + nxt.start() if nxt else len(s))
    block = s[start:end]
    new, n = re.subn(r'(?m)^' + re.escape(key) + r'\s*=.*$', f'{key} = {value}', block, count=1)
    assert n == 1, (path, section, key)
    open(path, 'w').write(s[:start] + new + s[end:])
app, cfg = f'{d}/app.toml', f'{d}/config.toml'
edit(app, '', 'minimum-gas-prices', '"0.01stake"')  # anti-spam: an ML-DSA send at 400k gas costs 4000stake
edit(app, 'api', 'enable', 'true')
edit(app, 'api', 'address', f'"tcp://127.0.0.1:{api}"')
edit(app, 'api', 'enabled-unsafe-cors', 'true')
edit(app, 'grpc', 'address', f'"127.0.0.1:{grpc}"')
edit(cfg, 'rpc', 'laddr', f'"tcp://127.0.0.1:{rpc}"')
edit(cfg, 'p2p', 'laddr', f'"tcp://127.0.0.1:{p2p}"')
edit(cfg, 'rpc', 'pprof_laddr', '""')
P
echo "validator $($S keys show validator -a $K)"
echo "faucet    $($S keys show faucet -a $K)"
echo "consensus key type: $(python3 -c "import json;print(json.load(open('$H/config/priv_validator_key.json'))['pub_key']['type'])")"
