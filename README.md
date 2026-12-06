# pq-wallet

Post-quantum (ML-DSA-65, NIST FIPS 204) accounts for Cosmos SDK v0.55 chains, in JavaScript, and a browser wallet built on them.

Cosmos SDK v0.55 verifies ML-DSA-65 signatures for user accounts, but only the CLI keyring can make them: CosmJS has no support ([cosmjs#1986](https://github.com/cosmos/cosmjs/issues/1986)) and no hardware wallet implements ML-DSA. This fills that gap.

**Status: experimental, testnet only, not audited. Do not use it for real funds.**

- Wallet: https://wallet.shieldagent.net (create, restore, test coins, send)
- Testnet `pqnet-1`: accounts **and the validator's consensus key** are ML-DSA-65 (genesis `pub_key_types = ["ml_dsa_65"]`), so every block carries a 3,309-byte ML-DSA-65 commit signature. Public API https://testnet-api.shieldagent.net (only the paths the wallet needs, plus `POST /faucet`).

## What is checked

| Claim | How it is checked |
|---|---|
| Same key and address as the Cosmos SDK for the same mnemonic | `test/run.mjs` against values printed by SDK v0.55.2 `hd.MlDsa65` (`spike/sdk/main.go`) and by `simd keys add --algo ml_dsa_65 --recover` |
| Same ML-DSA-65 keys and signatures as CometBFT's implementation (cloudflare/circl v1.6.5) | `test/circl-vectors.json` from `spike/go/main.go`: identical public keys and byte-identical deterministic signatures for 3 seeds; each side verifies the other |
| A chain accepts the transaction | `PQ_API=http://localhost:1317 node test/run.mjs` sends a bank transfer on a local simd v0.55.2 and checks it is in a block; the same transfer with one signature byte flipped is rejected (code 4) |
| The deployed wallet works against the public testnet | `node test/e2e-live.mjs` (Chrome): new wallet, faucet, send, balance drops by amount + fee |
| The wallet works in a real browser | `npm run e2e` (Chrome): create shows 24 words, the vault holds no clear phrase, wrong password fails, restore gives the SDK address, a transfer is included and the balance drops, exactly one screen is visible at a time |

## Measured (same bank send, local simd v0.55.2, default params)

| | secp256k1 | ML-DSA-65 |
|---|---|---|
| Transaction size | 301 bytes | 5,469 bytes (about 18x) |
| Gas, account's 2nd tx | 48,102 | 197,059 (about 4x) |
| Signature / public key | 64 / 33 bytes | 3,309 / 1,952 bytes |

## How it derives keys

Same as `cosmos-sdk/crypto/hd/mldsa65.go`: BIP39 mnemonic → BIP32 `m/44'/118'/0'/0/i` → the 32-byte private key is the ML-DSA-65 keygen seed. Signing is deterministic with an empty context, as CometBFT `crypto/mldsa65`. Address = bech32 of the first 20 bytes of SHA-256(public key). Public key type URL `/cosmos.crypto.mldsa65.PubKey`.

## What ML-DSA-65 does and does not protect

It stops a quantum computer from working out a private key from a public key. It does not stop a stolen recovery phrase, signing a transfer you did not read, a lookalike address, a compromised dependency, timing side channels in JavaScript, or coins left on an old secp256k1 address. The wallet: keeps the phrase only encrypted (PBKDF2-SHA256 600,000 rounds, AES-256-GCM) in the browser, shows recipient, amount and fee before signing, warns when a recipient looks like a past one, loads no remote scripts (strict CSP), pins every dependency, and locks after 10 idle minutes.

## Run

```sh
npm install
npm test                     # offline checks
npm run build                # web/dist/app.js
sh spike/chain/init.sh       # local chain (needs simd v0.55.2 built into spike/chain/simd)
python3 -m http.server 8815 -d web
npm run e2e
```

Uses `@noble/post-quantum`, `@noble/curves`, `@noble/hashes`, `@scure/bip39`, `@scure/bip32`, `@scure/base` and `cosmjs-types`. No cryptographic algorithm is implemented here.

Licence: Apache-2.0 (see LICENSE). By ShieldAgent (https://shieldagent.net), which also offers post-quantum migration reviews and wallet integration for chain teams: contact@shieldagent.net.
