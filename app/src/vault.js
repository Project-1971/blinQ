// v0.18.0: optional encryption of the data on this phone (chats, contacts, Signal keys, identity, media).
// A random data key encrypts the data; the data key itself is stored wrapped by a key made from the PIN.
// Fails closed: while locked, reading or writing a protected key throws, so the app can never overwrite it with an empty value.
import sodium from "libsodium-wrappers";
const raw = { get: Storage.prototype.getItem, set: Storage.prototype.setItem, del: Storage.prototype.removeItem };
const PLAIN = /^(blinq\.p\.|blinq\.dk$|blinq\.enc$|blinq\.done$)/; // settings, the wrapped key and the on/off flag stay readable on the lock screen
const SECRET = (k) => (k.startsWith("blinq.") || k.startsWith("mess.")) && !PLAIN.test(k);
const TAG = "enc1:", ITER = 300000;
let DK = null, on = false, ready = false;
const b64 = (u) => sodium.to_base64(u, sodium.base64_variants.ORIGINAL), unb64 = (s) => sodium.from_base64(s, sodium.base64_variants.ORIGINAL);
const lockedErr = () => Object.assign(new Error("BlinQ is locked"), { locked: true });
function box(bytes, key) { const n = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES), c = sodium.crypto_secretbox_easy(bytes, n, key), o = new Uint8Array(n.length + c.length); o.set(n); o.set(c, n.length); return b64(o); }
function unbox(s, key) { const o = unb64(s), N = sodium.crypto_secretbox_NONCEBYTES; return sodium.crypto_secretbox_open_easy(o.subarray(N), o.subarray(0, N), key); } // throws if the key is wrong
export const seal = (str) => TAG + box(sodium.from_string(str), DK);
export const open = (s) => sodium.to_string(unbox(s.slice(TAG.length), DK));
const kek = async (pin, salt, it) => new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: it }, await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]), 256));
async function wrap(pin) { const salt = crypto.getRandomValues(new Uint8Array(16)), j = JSON.stringify({ s: b64(salt), i: ITER, w: box(DK, await kek(pin, salt, ITER)) }); return () => raw.set.call(localStorage, "blinq.dk", j); }

export async function init() { await sodium.ready; ready = true; on = raw.get.call(localStorage, "blinq.enc") === "1"; }
export const encrypted = () => on;
export const locked = () => on && !DK;
export const active = () => on && !!DK && ready; // media.js: encrypt new values?
export async function unlock(pin) {
  try { const w = JSON.parse(raw.get.call(localStorage, "blinq.dk")); DK = unbox(w.w, await kek(pin, unb64(w.s), w.i)); return true; } catch { DK = null; return false; }
}
// Rewrites every protected key in the wanted form. Safe to run again: it only touches keys that are in the other form, and checks each one first.
export function migrate() {
  let n = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i); if (!SECRET(k)) continue;
    const v = raw.get.call(localStorage, k); if (v === null) continue;
    if (on && !v.startsWith(TAG)) { const e = seal(v); if (open(e) !== v) throw new Error("check failed"); raw.set.call(localStorage, k, e); n++; }
    else if (!on && v.startsWith(TAG)) { raw.set.call(localStorage, k, open(v)); n++; }
  }
  return n;
}
export async function enable(pin) {
  if (on || !pin) return;
  DK = sodium.randombytes_buf(32); (await wrap(pin))();
  const t = seal("x"); if (open(t) !== "x") throw new Error("check failed");
  raw.set.call(localStorage, "blinq.enc", "1"); on = true; // from here on, reads accept both forms and new writes are encrypted
  migrate();
}
// Turning off is two steps so the data key is still there while media is converted: disable() then finishDisable().
export function disable() { if (!on || !DK) return false; on = false; migrate(); return true; }
export function finishDisable() { if (on) return; raw.del.call(localStorage, "blinq.enc"); raw.del.call(localStorage, "blinq.dk"); DK = null; }
// Returns a function that stores the re-wrapped key. The caller runs it at the same moment it stores the new PIN, so the two never disagree.
export const rewrap = async (pin) => (on && DK ? wrap(pin) : () => {});

Storage.prototype.getItem = function (k) {
  const v = raw.get.call(this, k);
  if (this !== localStorage || v === null || typeof v !== "string" || !v.startsWith(TAG) || !SECRET(String(k))) return v;
  if (!DK) throw lockedErr();
  return open(v);
};
Storage.prototype.setItem = function (k, v) {
  if (this === localStorage && on && SECRET(String(k))) { if (!DK) throw lockedErr(); return raw.set.call(this, k, seal(String(v))); }
  return raw.set.call(this, k, v);
};
