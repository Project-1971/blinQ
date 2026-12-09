// Encrypted sync of contacts, groups, broadcasts, block list and settings. Never messages, media or drafts.
import { signedCall, lockBox, openBox } from "./cloud.js";
import { contacts, pref, setPref } from "./data.js";

const MAX = 700 * 1024;
const PREFS = ["handle", "nm", "rm", "ng", "rg", "nb", "tone", "tg", "tb", "about", "photo", "theme", "wp", "nop", "tone", "snd", "sndsent", "v.n", "v.p", "v.a", "fs", "rr"];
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

// Adds what this phone is missing, and takes over newer block / unblock / leave changes. Nothing else local is removed. On sign-in the server's settings win.
function merge(remote, remoteWins) {
  const mine = contacts(), added = [];
  for (const [id, c] of Object.entries(remote.contacts || {})) {
    if (!CONTACT_ID.test(id) || !c || typeof c.name !== "string") continue;
    if (mine[id]) { // already known: only a newer block / unblock / leave from the other phone is taken over
      const m = mine[id], rb = +c.bt || 0; if (rb <= (+m.bt || 0)) continue;
      if (c.state === "blocked" && m.state !== "blocked") { m.state = "blocked"; m.bt = rb; }
      else if (c.state === "ok" && m.state === "blocked") { m.state = "ok"; m.bt = rb; }
      if (c.left && !m.left && m.g) { m.left = 1; m.bt = rb; }
      continue;
    }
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
  const r = await signedCall("push", me, { base, data: await lockBox(key, enc.encode(text)) });
  setPref("syncv", r.version); setPref("synced", await hash(text)); setPref("syncat", Date.now()); setPref("syncn", Object.keys(JSON.parse(text).contacts).length);
}
// Takes newer data from the server. Nothing local is removed.
async function down(me, key, remoteWins) {
  const remote = await pull(me, key); lastPull = Date.now();
  if (remote.version > +pref("syncv", "0") && remote.text) { merge(JSON.parse(remote.text), remoteWins); setPref("syncdown", Date.now()); }
  setPref("syncv", remote.version);
  if (remote.text) setPref("syncn", Object.keys(JSON.parse(remote.text).contacts || {}).length);
  return remote;
}

let busy = null, lastPull = 0;
async function run(me, join) {
  const key = vaultKey();
  if (!key || !pref("user", "")) return;
  if (join === "signin" || join === "enable" || !pref("syncv", "")) {
    const remote = await pull(me, key);
    if (remote.text) { merge(JSON.parse(remote.text), join === "signin"); setPref("syncdown", Date.now()); }
    lastPull = Date.now();
    await push(me, key, remote.version, serialize()); // also stops an older phone from overwriting
    return;
  }
  if (join === "now" || Date.now() - lastPull > 60000) await down(me, key);
  const text = serialize();
  if ((await hash(text)) === pref("synced", "")) return;
  try { await push(me, key, +pref("syncv", "0"), text); }
  catch (e) {
    if (e.status !== 409) throw e;
    await down(me, key); // another phone saved first: take its contacts, then save the merged result
    await push(me, key, +pref("syncv", "0"), serialize());
  }
}
const why = (e) => e.status === 413 ? "Data is too large" : e.status === 429 ? "Too many requests. Try again later." : e.status === 404 ? "Account not found on the server" : e instanceof TypeError ? "No connection" : String(e.message || e).slice(0, 100);
// join: "signin" (fresh phone), "enable" (turning sync on here) or "now" (check the server right away).
export async function syncNow(me, join) {
  while (busy) await busy.catch(() => {});
  busy = run(me, join);
  try { await busy; if (pref("syncerr", "")) setPref("syncerr", ""); }
  catch (e) { setPref("syncerr", why(e)); throw e; }
  finally { busy = null; }
}
export const forgetSync = () => ["blinq.vk", "blinq.p.syncv", "blinq.p.synced", "blinq.p.trying", "blinq.p.syncat", "blinq.p.syncoff", "blinq.p.syncn", "blinq.p.syncdown", "blinq.p.syncerr"].forEach((k) => localStorage.removeItem(k));
export const syncOn = () => !!vaultKey();
const when = (t) => (+t ? new Date(+t).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "Never");
export function syncState() {
  if (!vaultKey()) return "Off";
  if (pref("syncerr", "")) return "Problem";
  return +pref("syncat", "0") ? "On · " + when(pref("syncat", "0")) : "Waiting";
}
export const syncInfo = () => [
  ["Contacts on this phone", String(Object.keys(contacts()).filter((id) => !contacts()[id].old).length)],
  ["Contacts on the server", pref("syncn", "") || "Unknown"],
  ["Last upload", when(pref("syncat", "0"))],
  ["Last download", when(pref("syncdown", "0"))],
  ["Version", pref("syncv", "") || "None"],
  ...(pref("syncerr", "") ? [["Problem", pref("syncerr", "")]] : []),
];
