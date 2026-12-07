// Local EVM stack for tests: anvil, the deploy script (helper, verifier, factory, test tokens) and the relayer.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { rpc } from '../src/evm.js';

const PATH = `${process.env.HOME}/.foundry/bin:${process.env.PATH}`; // CI puts foundry on PATH already
export const FUNDER = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'; // anvil's public test account #0

export async function startEvm(port) {
  const url = `http://127.0.0.1:${port}`;
  const anvil = spawn('anvil', ['--port', String(port), '--silent'], { env: { ...process.env, PATH } });
  for (let i = 0; ; i++) { try { await rpc(url).chainId(); break; } catch { if (i > 50) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 100)); } }
  const out = execFileSync('forge', ['script', 'script/Deploy.s.sol', '--rpc-url', url, '--broadcast', '--unlocked', '--sender', FUNDER],
    { cwd: new URL('../evm/', import.meta.url).pathname, env: { ...process.env, PATH } }).toString();
  const at = Object.fromEntries([...out.matchAll(/^\s+(helper|verifier|factory|tUSDC|tUSDT) (0x[0-9a-fA-F]{40})$/gm)].map((m) => [m[1], m[2]]));
  if (Object.keys(at).length !== 5) throw new Error('deploy script did not print 5 addresses');
  return { url, at, stop: () => anvil.kill() };
}

export async function startRelayer({ url, at }, port) {
  const dir = mkdtempSync(`${tmpdir()}/relay-`);
  writeFileSync(`${dir}/key`, '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a'); // anvil's public test account #2
  writeFileSync(`${dir}/cfg.json`, JSON.stringify({ state: `${dir}/state.json`, port, chains: { base: { rpc: url, chainId: 31337, factory: at.factory, verifier: at.verifier, tUSDC: at.tUSDC, tUSDT: at.tUSDT } } }));
  const relayer = spawn('node', [new URL('../testnet/base-relay.mjs', import.meta.url).pathname], { env: { ...process.env, RELAY_CONFIG: `${dir}/cfg.json`, CREDENTIALS_DIRECTORY: dir } });
  relayer.stderr.on('data', (d) => process.stderr.write(d));
  await new Promise((ok, fail) => { relayer.stdout.once('data', ok); relayer.once('exit', (c) => fail(new Error(`relayer exited with ${c}`))); });
  return { url: `http://127.0.0.1:${port}`, stop: () => relayer.kill() };
}
