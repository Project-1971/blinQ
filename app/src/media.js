// ছবি রাখার জন্য IndexedDB (localStorage-এর ৫ MB সীমা এড়াতে)
const open = () => new Promise((res, rej) => { const r = indexedDB.open("blinq-media", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const run = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction("kv", mode), q = fn(t.objectStore("kv")); t.oncomplete = () => { db.close(); res(q?.result); }; t.onerror = () => rej(t.error); }); };
import { active, seal, open as unseal, encrypted } from "./vault.js";
const wrapV = (v) => (active() ? { e: 1, d: seal(JSON.stringify(v)) } : v);
const unwrapV = (v) => (v && v.e === 1 && typeof v.d === "string" ? JSON.parse(unseal(v.d)) : v);
export const mput = (k, v) => run("readwrite", (s) => s.put(wrapV(v), k));
export const mget = (k) => run("readonly", (s) => s.get(k)).then(unwrapV);
// Brings every stored value into the current form (encrypted or plain). Safe to run again.
export async function mremap() {
  const ks = await run("readonly", (s) => s.getAllKeys()); let n = 0;
  for (const k of ks) { const v = await run("readonly", (s) => s.get(k)), isE = !!(v && v.e === 1 && typeof v.d === "string"); if (active() && !isE) { await run("readwrite", (s) => s.put(wrapV(v), k)); n++; } else if (!encrypted() && isE) { await run("readwrite", (s) => s.put(unwrapV(v), k)); n++; } }
  return n;
}
export const mdel = (k) => run("readwrite", (s) => s.delete(k));
export const mkeys = (prefix) => run("readonly", (s) => s.getAllKeys()).then((ks) => ks.filter((k) => String(k).startsWith(prefix)));
