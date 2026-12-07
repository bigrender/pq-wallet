// QR code for an address, written here instead of pulled in as a dependency: code in this page can read keys.
// ponytail: one size only, version 4 with error correction L (33x33, up to 78 bytes); an address is 42-45 bytes.
// Follows ISO/IEC 18004 as laid out in Nayuki's reference implementation. Checked by decoding with OpenCV (test/run.mjs).
const SIZE = 33, DATA = 80, EC = 20;

const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z; };
function ecc(data) { // Reed-Solomon over GF(256), generator with roots 2^0..2^19
  const div = Array(EC - 1).fill(0).concat(1);
  for (let i = 0, root = 1; i < EC; i++, root = mul(root, 2)) {
    for (let j = 0; j < div.length; j++) { div[j] = mul(div[j], root); if (j + 1 < div.length) div[j] ^= div[j + 1]; }
  }
  const rem = Array(EC).fill(0);
  for (const b of data) { const f = b ^ rem.shift(); rem.push(0); div.forEach((c, i) => (rem[i] ^= mul(c, f))); }
  return rem;
}

const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];

function penalty(m) { // rules 1, 2 and 4 of the standard; enough to avoid the worst masks
  let p = 0, dark = 0;
  for (let a = 0; a < SIZE; a++) for (const line of [(i) => m[a][i], (i) => m[i][a]]) {
    for (let i = 0, run = 1; i < SIZE; i++, run++) if (i === SIZE - 1 || line(i) !== line(i + 1)) { if (run >= 5) p += run - 2; run = 0; }
  }
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    dark += m[y][x];
    if (x < SIZE - 1 && y < SIZE - 1 && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
  }
  return p + Math.floor(Math.abs(dark * 20 - SIZE * SIZE * 10) / (SIZE * SIZE)) * 10;
}

/** Rows of 0/1 modules (33x33) for `text`, without the quiet zone. */
export function qr(text) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 78) throw new Error('too long for this QR size');
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, DATA * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < DATA; pad ^= 0xec ^ 0x11) data.push(pad);
  const all = data.concat(ecc(data));

  const m = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
  const fn = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
  const set = (x, y, v) => { m[y][x] = v ? 1 : 0; fn[y][x] = true; };
  for (let i = 0; i < SIZE; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [SIZE - 4, 3], [3, SIZE - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy;
      if (x >= 0 && x < SIZE && y >= 0 && y < SIZE) set(x, y, d !== 2 && d !== 4);
    }
  }
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(26 + dx, 26 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  const format = (mask) => { // EC level L = 01, then BCH(15,5)
    const d = (1 << 3) | mask;
    let r = d;
    for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    const f = ((d << 10) | r) ^ 0x5412, bit = (i) => (f >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(SIZE - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, SIZE - 15 + i, bit(i));
    set(8, SIZE - 8, 1);
  };
  format(0); // reserve the format areas before placing data

  for (let right = SIZE - 1, i = 0; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < SIZE; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? SIZE - 1 - vert : vert;
      if (!fn[y][x] && i < all.length * 8) { m[y][x] = (all[i >>> 3] >>> (7 - (i & 7))) & 1; i++; }
    }
  }

  let best = null;
  for (let k = 0; k < 8; k++) {
    const c = m.map((row, y) => row.map((v, x) => (!fn[y][x] && MASKS[k](x, y) ? v ^ 1 : v)));
    const keep = m.map((r) => r.slice());
    m.splice(0, SIZE, ...c); format(k);
    const s = penalty(m);
    if (!best || s < best.s) best = { s, rows: m.map((r) => r.slice()) };
    m.splice(0, SIZE, ...keep);
  }
  return best.rows;
}
