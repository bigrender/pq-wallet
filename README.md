# pq-wallet

Post-quantum (ML-DSA, NIST FIPS 204) accounts in JavaScript, and a browser wallet built on them:

- **Cosmos SDK v0.55 chains**: native ML-DSA-65 accounts (below).
- **EVM chains, Base first**: an ML-DSA-44 smart-account vault for ETH and any ERC-20 (USDC, USDT), checked on-chain ([EVM section](#evm-base-ml-dsa-44-vault)). Local chain only so far.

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

It stops a quantum computer from working out a private key from a public key. One limit comes from the SDK's derivation, which this wallet must match: the ML-DSA-65 seed *is* the secp256k1 private key at `m/44'/118'/0'/0/i`. If the same phrase is also used in an ordinary secp256k1 wallet (Keplr, Leap, a Ledger) and that account ever sends a transaction, its public key is on-chain, and a quantum computer that recovers that secp256k1 key also has the ML-DSA seed. Use a phrase from this wallet only in this wallet. It also does not stop a stolen recovery phrase, signing a transfer you did not read, a lookalike address, a compromised dependency, timing side channels in JavaScript, or coins left on an old secp256k1 address. The wallet: keeps the phrase only encrypted (PBKDF2-SHA256 600,000 rounds, AES-256-GCM) in the browser, shows recipient, amount and fee before signing, warns when a recipient looks like a past one, loads no remote scripts (strict CSP), pins every dependency, and locks after 10 idle minutes.

## EVM (Base, OP, Arbitrum): ML-DSA-44 vault

EVM accounts can only sign with secp256k1, so the post-quantum key lives in a contract: `evm/src/PQVault.sol` holds ETH and any ERC-20 and moves them only when `execute(to, value, data, deadline, signature)` carries an ML-DSA-44 signature by its owner key. The signature is checked on-chain by Fireblocks' [evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier) (MIT, standard FIPS 204, **not audited**; a git submodule pinned at `cca262b`). It covers chain id, vault address, nonce, target, value, calldata hash and deadline, so a signature cannot be replayed, moved to another chain or vault, or changed. Anyone may submit a signed call (a relayer pays the gas); it can only do what the owner signed.

The vault address is CREATE2 from the factory and the owner's public key, so it can receive funds before it is deployed, and anyone can deploy it. The factory cannot check on-chain that the key data is genuine (the verifier can't); the wallet builds it from its own key and derives the address from it.

Key: `src/evm.js` derives the ML-DSA-44 seed with SLIP-0010's hardened-only HMAC-SHA512 chain from the BIP-39 seed, master string `ShieldAgent ML-DSA-44 seed`, path `m/44'/60'/0'/0'/i'`. No elliptic-curve key sits on that path. It is this project's own scheme, so no other wallet derives the same key yet.

| Claim | How it is checked |
|---|---|
| A signature made by the wallet's library verifies in the on-chain verifier; a changed message or signature does not | `evm/test/Verify44.t.sol` (forge, via `vm.ffi` to `@noble/post-quantum`) |
| The JS key blob is byte-identical to Fireblocks' `prepare.py` | `test/run.mjs` |
| The derivation matches an independent implementation | pinned values in `test/run.mjs`, cross-checked once with Python `hmac`/`hashlib` |
| Replay, other recipient, amount, deadline, chain or vault, and expired signatures are refused; a failed call changes nothing | `evm/test/PQVault.t.sol`; mutation-checked (dropping the chain id, the nonce bump or the deadline check fails the tests) |
| End to end on a local chain: JS address = factory address, funds received before deploy, ETH and a USDT-style token sent with JS signatures, replay and a flipped byte refused | `test/evm-e2e.mjs` on anvil |

Measured on anvil: one ML-DSA-44 verification 1.22M gas; deploying a vault (key data 20,545 bytes + vault) 4.86M gas once; an ETH or token send 1.33-1.35M gas (an ordinary ETH transfer is 21,000). Signature 2,420 bytes, public key 1,312 bytes.

Live on three Ethereum L2 testnets since 2026-12-07, in the wallet at https://wallet.shieldagent.net: Base Sepolia (84532), OP Sepolia (11155420) and Arbitrum Sepolia (421614). The contracts were created from the same key at the same nonces, so they have the same addresses on all three, and a vault has one address everywhere (`testnet/base-deploy.mjs` refuses to deploy at any other nonce). A signature still names its chain, so it cannot be replayed on another one.

| Contract | Address (all three chains) |
|---|---|
| Verifier (Fireblocks, unaudited) | `0xb12e729bEb8E52e361C9e7250bDC8E960d8511Ba` |
| Vault factory | `0x81DdfDA2e332b208C1f99ED6Ab1F9b71583220Fb` |
| tUSDC (test token, no value) | `0x886fd32274Ea22B12638e45Fd8fa85252a88CC85` |
| tUSDT (test token, no value, USDT-style `transfer`) | `0x92347da5B04ed6ABf61541bf0E531bBEcDc77aD3` |

Explorers: [Base Sepolia](https://sepolia.basescan.org/address/0x81DdfDA2e332b208C1f99ED6Ab1F9b71583220Fb) · [OP Sepolia](https://sepolia-optimism.etherscan.io/address/0x81DdfDA2e332b208C1f99ED6Ab1F9b71583220Fb) · [Arbitrum Sepolia](https://sepolia.arbiscan.io/address/0x81DdfDA2e332b208C1f99ED6Ab1F9b71583220Fb)

The testnet relayer (`testnet/base-relay.mjs`, one process for all chains, address `0xF4EEA05b362aE7c105cf83aBba683e84d3f4055F`) pays the gas and hands out test tokens, with daily limits per chain. `test/e2e-live.mjs` runs the whole flow on each chain: new wallet, test tokens, a tUSDC send that deploys the vault on the way. Not on any mainnet: that waits for an external audit.

Not done yet: gas refunds to the relayer. NFTs sent with `safeTransferFrom` are refused (no receiver hooks).

## Run

```sh
npm install
npm test                     # offline checks
npm run build                # web/dist/app.js
sh spike/chain/init.sh       # local chain (needs simd v0.55.2 built into spike/chain/simd)
python3 -m http.server 8815 -d web
npm run e2e
npm run test:evm             # forge tests + anvil end to end (needs foundry, python3)
```

Clone with `--recursive` (the EVM verifier is a submodule). Uses `@noble/post-quantum`, `@noble/curves`, `@noble/hashes`, `@scure/bip39`, `@scure/bip32`, `@scure/base` and `cosmjs-types`. No cryptographic algorithm is implemented here. The one piece written here instead of taken from a library is the QR code on the receive screen (`src/qr.js`), so that no extra package runs next to the keys; it matches the npm `qrcode` library bit for bit.

## Verify the live wallet

The footer of https://wallet.shieldagent.net shows the commit it was built from. On a clean checkout of that commit:

```sh
npm ci
npm run verify               # rebuilds and compares index.html, style.css and dist/app.js with the live files
```

If any file differs, the page you are using is not this code.

## Browser hardening

- Content-Security-Policy: scripts only from the page's own origin, no inline code, network access only to the chain and relayer endpoints, and Trusted Types with no policy, so nothing can turn a string into HTML or script.
- The recovery phrase is stored only encrypted: scrypt (N=2^17, r=8, p=1, 128 MiB per guess) and AES-256-GCM. Wallets saved before 2026-12-07 used PBKDF2-SHA256 and are moved to scrypt on the next unlock.
- The phrase is hidden until you ask to see it, the wallet locks after 10 minutes, and the vault nonce is read from two RPC providers (the newer answer wins), so a lagging node cannot make a signature fail.

Licence: Apache-2.0 (see LICENSE). By ShieldAgent (https://shieldagent.net), which also offers post-quantum migration reviews and wallet integration for chain teams: contact@shieldagent.net.
