// Encrypted sync of contacts, groups, broadcasts, block list and settings. Never messages, media or drafts.
import { signedCall, lockBox, openBox } from "./cloud.js";
import { contacts, pref, setPref } from "./data.js";

const MAX = 700 * 1024;
const PREFS = ["about", "photo", "theme", "wp", "nop", "tone", "snd", "sndsent", "v.n", "v.p", "v.a"];
const CONTACT_ID = /^([A-Za-z0-9_-]{43}|[gb][0-9a-f]{16})$/;
const enc = new TextEncoder();
const vaultKey = () => { const v = localStorage.getItem("blinq.vk"); return v && Uint8Array.from(atob(v), (c) => c.charCodeAt(0)); };

function snapshot() {
  const list = {}, iks = {}, prefs = {};
  for (const [id, { dr, ur, uf, ...c }] of Object.entries(contacts())) {
    if (c.old) continue; // read-only leftovers of a private backup
    list[id] = c;
    const k = localStorage.getItem("blinq.ik." + id); if (k) iks[id] = k;
  }
  for (const p of PREFS) { const v = pref(p, null); if (v !== null) prefs[p] = v; }
  return { contacts: list, iks, prefs, name: localStorage.getItem("blinq.name") || "" };
}
function serialize() {
  const s = snapshot();
  let out = JSON.stringify(s);
  if (out.length > MAX) { for (const c of Object.values(s.contacts)) delete c.photo; out = JSON.stringify(s); } // photos go first
  return out;
}
const hash = async (s) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));

// Adds what this phone is missing. Nothing local is removed. On sign-in the server's settings win.
function merge(remote, remoteWins) {
  const mine = contacts(), added = [];
  for (const [id, c] of Object.entries(remote.contacts || {})) {
    if (!CONTACT_ID.test(id) || !c || typeof c.name !== "string" || mine[id]) continue;
    mine[id] = c;
    const k = remote.iks?.[id]; if (typeof k === "string" && !localStorage.getItem("blinq.ik." + id)) localStorage.setItem("blinq.ik." + id, k);
    if (c.state === "ok" && !c.g && !c.b) added.push(id);
  }
  localStorage.setItem("blinq.d.c", JSON.stringify(mine));
  for (const p of PREFS) if (typeof remote.prefs?.[p] === "string" && (remoteWins || pref(p, null) === null)) setPref(p, remote.prefs[p]);
  if (typeof remote.name === "string" && (remoteWins || !localStorage.getItem("blinq.name"))) localStorage.setItem("blinq.name", remote.name.slice(0, 30));
  // New sessions are needed with every contact that came from the server.
  if (added.length) setPref("rekey", JSON.stringify([...new Set([...JSON.parse(pref("rekey", "[]")), ...added])]));
}

async function pull(me, key) {
  const r = await signedCall("pull", me, {});
  return { version: r.version, text: r.data ? new TextDecoder().decode(await openBox(key, r.data)) : null };
}
async function push(me, key, base, text) {
  setPref("trying", await hash(text)); // lets a lost reply be recognised later
  const r = await signedCall("push", me, { base, data: await lockBox(key, enc.encode(text)) });
  setPref("syncv", r.version); setPref("synced", await hash(text)); setPref("syncat", Date.now());
}

let busy = null;
async function run(me, join) {
  const key = vaultKey();
  if (!key || !pref("user", "") || (pref("syncoff", "") && !join)) return;
  if (join || !pref("syncv", "")) {
    const remote = await pull(me, key);
    if (remote.text) merge(JSON.parse(remote.text), join === "signin");
    await push(me, key, remote.version, serialize()); // also stops an older phone from overwriting
    setPref("syncoff", "");
    return;
  }
  const text = serialize();
  if ((await hash(text)) === pref("synced", "")) return;
  try { await push(me, key, +pref("syncv", "0"), text); }
  catch (e) {
    if (e.status !== 409) throw e;
    const remote = await pull(me, key);
    if (remote.text && (await hash(remote.text)) === pref("trying", "")) { setPref("syncv", remote.version); setPref("synced", pref("trying", "")); }
    else setPref("syncoff", "1"); // another phone is in charge now
  }
}
// join: "signin" (fresh phone) or "enable" (turning sync on here).
export async function syncNow(me, join) {
  while (busy) await busy.catch(() => {});
  busy = run(me, join);
  try { await busy; } finally { busy = null; }
}
export const forgetSync = () => ["blinq.vk", "blinq.p.syncv", "blinq.p.synced", "blinq.p.trying", "blinq.p.syncat", "blinq.p.syncoff"].forEach((k) => localStorage.removeItem(k));
export function syncState() {
  if (!vaultKey()) return "Off";
  if (pref("syncoff", "")) return "Stopped: used on another phone";
  const t = +pref("syncat", "0");
  return t ? "On · " + new Date(t).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "Waiting";
}
