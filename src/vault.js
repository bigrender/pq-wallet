// Encrypts the mnemonic with the user's password: scrypt (N=2^17, r=8, p=1: 128 MiB per guess, the OWASP figure)
// then AES-256-GCM. The result is safe to keep in localStorage; without the password it is useless.
// Boxes from before 2026-12-07 used PBKDF2-SHA256 (600,000 rounds); open() still reads them and the wallet
// re-seals them with scrypt on the next unlock.
import { scryptAsync } from '@noble/hashes/scrypt.js';

const SCRYPT = { N: 2 ** 17, r: 8, p: 1 };
const enc = new TextEncoder();
const b64 = (u) => btoa(String.fromCharCode(...new Uint8Array(u)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const aes = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function key(password, salt, box) {
  if (box.kdf === 'scrypt') {
    if (box.N > 2 ** 20 || box.r > 16 || box.p > 4) throw new Error('unsupported parameters'); // a tampered box must not hang the page
    const raw = await scryptAsync(enc.encode(password), salt, { N: box.N, r: box.r, p: box.p, dkLen: 32 });
    try { return await aes(raw); } finally { raw.fill(0); }
  }
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: box.iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function seal(mnemonic, password) {
  if (password.length < 12) throw new Error('password must be at least 12 characters');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = { v: 2, kdf: 'scrypt', ...SCRYPT };
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(password, salt, box), enc.encode(mnemonic));
  return { ...box, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

export async function open(box, password) {
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, await key(password, unb64(box.salt), box), unb64(box.ct));
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error('wrong password');
  }
}

/** True for a box made with an older, weaker setting: re-seal it after a successful open. */
export const outdated = (box) => box.kdf !== 'scrypt' || box.N < SCRYPT.N;
