// Encrypted backup file: PBKDF2-SHA256 (600k rounds) + AES-256-GCM. The password is never stored.
import { mput, mget, mkeys } from "./media.js";

const ROUNDS = 600000;
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function keyFor(password, salt, use) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: ROUNDS, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, [use]);
}
export async function seal(obj, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(password, salt, "encrypt"), new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ blinq: 1, salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(data)) });
}
// Drive backups: the key made from the password is saved on the phone, so no password is asked each time.
// The file has the same format as above (same salt kept), so the password alone opens it with unseal().
export async function makeSavedKey(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: ROUNDS, hash: "SHA-256" }, base, 256);
  return JSON.stringify({ s: b64(salt), k: b64(new Uint8Array(bits)) });
}
export async function sealSaved(obj, saved) {
  const { s, k } = JSON.parse(saved), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", unb64(k), "AES-GCM", false, ["encrypt"]);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ blinq: 1, salt: s, iv: b64(iv), data: b64(new Uint8Array(data)) });
}
export async function unseal(text, password) {
  let f; try { f = JSON.parse(text); if (f.blinq !== 1) throw 0; } catch { throw new Error("This is not a BlinQ backup file"); }
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(f.iv) }, await keyFor(password, unb64(f.salt), "decrypt"), unb64(f.data));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch { throw new Error("Wrong password or damaged file"); }
}

const PREFS = ["blinq.name", "blinq.p.about", "blinq.p.photo", "blinq.p.theme", "blinq.p.user", "blinq.p.handle", "blinq.p.v.n", "blinq.p.v.p", "blinq.p.v.a"];
const CONTACT_ID = /^([A-Za-z0-9_-]{43}|[gb][0-9a-f]{16})$/;
const keys = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
const json = (k, d) => JSON.parse(localStorage.getItem(k) || d);

// "permanent" carries the identity. "private" carries only contact names and (optionally) chats.
// Session state is never included: reusing old ratchet state is unsafe, new sessions are built after restore.
// withMedia (photos, voice, documents) defaults to the same as withChats.
export async function collect(type, withChats, withMedia = withChats) {
  const store = {}, media = {};
  const take = (k) => { const v = localStorage.getItem(k); if (v !== null) store[k] = v; };
  const contacts = json("blinq.d.c", "{}");
  for (const c of Object.values(contacts)) { delete c.dr; delete c.ur; delete c.uf; }
  if (type === "permanent") {
    ["mess.identity.v1", "blinq.ikp", "blinq.rid", ...PREFS].forEach(take);
    keys().filter((k) => k.startsWith("blinq.ik.")).forEach(take);
  }
  if (withChats) {
    keys().filter((k) => k.startsWith("blinq.d.m.")).forEach(take);
    if (withMedia) for (const k of await mkeys("m:")) media[k] = await mget(k);
  }
  return { type, at: Date.now(), contacts, store, media };
}

// Call only on a fresh install.
export async function apply(b) {
  const permanent = b.type === "permanent";
  if (permanent && !(b.store?.["mess.identity.v1"] && b.store["blinq.ikp"])) throw new Error("Backup is incomplete");
  const allowed = (k) => k.startsWith("blinq.d.m.") || (permanent && (["mess.identity.v1", "blinq.ikp", "blinq.rid", ...PREFS].includes(k) || k.startsWith("blinq.ik.")));
  for (const [k, v] of Object.entries(b.media || {})) if (k.startsWith("m:") && typeof v === "string" && v.startsWith("data:")) await mput(k, v);
  for (const [k, v] of Object.entries(b.store || {})) if (allowed(k) && typeof v === "string") localStorage.setItem(k, v);
  const contacts = {};
  for (const [id, c] of Object.entries(b.contacts || {})) {
    if (!CONTACT_ID.test(id) || !c || typeof c.name !== "string") continue;
    // A private restore gets a new ID, so old chats are read-only until the contact is added again.
    contacts[id] = permanent ? c : { ...c, old: 1, ...(c.g && { left: 1 }) };
  }
  localStorage.setItem("blinq.d.c", JSON.stringify(contacts));
  localStorage.setItem("blinq.p.acct", permanent ? "permanent" : "private");
}
