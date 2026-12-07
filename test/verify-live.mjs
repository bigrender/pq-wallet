// Is the live wallet exactly this code? Run `npm run verify` on a clean checkout of the commit shown in the
// wallet's footer: it rebuilds and compares every file the page loads with the copy served at WALLET.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const WALLET = process.env.WALLET || 'https://wallet.shieldagent.net/';
const files = { 'index.html': 'web/index.html', 'style.css': 'web/style.css', 'dist/app.js': 'web/dist/app.js' };
const sha = (b) => createHash('sha256').update(b).digest('hex');
let same = true;
for (const [path, local] of Object.entries(files)) {
  const live = Buffer.from(await (await fetch(new URL(path, WALLET), { cache: 'no-store' })).arrayBuffer());
  const mine = readFileSync(new URL(`../${local}`, import.meta.url));
  const ok = sha(live) === sha(mine);
  same &&= ok;
  console.log(`${ok ? 'same     ' : 'DIFFERENT'} ${path}  live ${sha(live).slice(0, 16)}  local ${sha(mine).slice(0, 16)}`);
}
console.log(same ? 'verify: the live wallet is this build' : 'verify: the live wallet differs from this build');
process.exit(same ? 0 : 1);
