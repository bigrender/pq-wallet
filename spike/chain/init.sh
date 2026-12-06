#!/bin/sh
# Local Cosmos SDK v0.55.2 chain with one ML-DSA-65 account (public test mnemonic "abandon ... about").
set -e
S=./simd; K="--keyring-backend test --home ./home"
rm -rf home
$S init node --chain-id pqtest --home ./home >/dev/null 2>&1
$S keys add val $K >/dev/null 2>&1
echo "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about" | $S keys add pq --algo ml_dsa_65 --recover $K >/dev/null 2>&1
echo "pq address: $($S keys show pq -a $K)"
$S genesis add-genesis-account val 1000000000stake $K
$S genesis add-genesis-account pq 1000000000stake $K
$S genesis gentx val 500000000stake --chain-id pqtest $K >/dev/null 2>&1
$S genesis collect-gentxs --home ./home >/dev/null 2>&1
sed -i '' 's/^minimum-gas-prices = .*/minimum-gas-prices = "0stake"/' home/config/app.toml
python3 -c "
import re;p='home/config/app.toml';s=open(p).read();s=re.sub(r'(\[api\][^\[]*?enable = )false',r'\1true',s,count=1);open(p,'w').write(s)"
sed -i '' 's/^timeout_commit = .*/timeout_commit = "1s"/' home/config/config.toml
echo genesis ok
