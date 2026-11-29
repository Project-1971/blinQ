// ছবি রাখার জন্য IndexedDB (localStorage-এর ৫ MB সীমা এড়াতে)
const open = () => new Promise((res, rej) => { const r = indexedDB.open("blinq-media", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const run = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction("kv", mode), q = fn(t.objectStore("kv")); t.oncomplete = () => { db.close(); res(q?.result); }; t.onerror = () => rej(t.error); }); };
export const mput = (k, v) => run("readwrite", (s) => s.put(v, k));
export const mget = (k) => run("readonly", (s) => s.get(k));
export const mdel = (k) => run("readwrite", (s) => s.delete(k));
export const mkeys = (prefix) => run("readonly", (s) => s.getAllKeys()).then((ks) => ks.filter((k) => String(k).startsWith(prefix)));
