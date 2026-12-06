// Creation code for testnet/base-deploy.mjs, from the same forge build as src/evm-vault-code.js.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const cwd = new URL('../evm/', import.meta.url).pathname;
const env = { ...process.env, PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}` };
const code = (id) => execFileSync('forge', ['inspect', id, 'bytecode'], { cwd, env }).toString().trim();
const runtime = readFileSync(`${cwd}evm-ml-dsa-verifier/helpers/f1600_170.hex`, 'utf8').trim();
console.log(JSON.stringify({
  helperInit: '0x61' + (runtime.length / 2).toString(16).padStart(4, '0') + '80600c6000396000f3' + runtime,
  verifier: code('MLDSA44Verifier'),
  factory: code('src/PQVault.sol:PQVaultFactory'),
  tUSDC: code('src/TestTokens.sol:TestUSDC'),
  tUSDT: code('src/TestTokens.sol:TestUSDT'),
}));
