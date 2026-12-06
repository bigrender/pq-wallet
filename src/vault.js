// Encrypts the mnemonic with the user's password (WebCrypto only: PBKDF2-SHA256 600,000 rounds, AES-256-GCM).
// The result is safe to keep in localStorage; without the password it is useless.
const ITER = 600000; // OWASP 2023 figure for PBKDF2-HMAC-SHA256
const enc = new TextEncoder();
const b64 = (u) => btoa(String.fromCharCode(...new Uint8Array(u)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function key(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function seal(mnemonic, password) {
  if (password.length < 12) throw new Error('password must be at least 12 characters');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(password, salt, ITER), enc.encode(mnemonic));
  return { v: 1, kdf: 'pbkdf2-sha256', iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

export async function open(box, password) {
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, await key(password, unb64(box.salt), box.iter), unb64(box.ct));
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error('wrong password');
  }
}
