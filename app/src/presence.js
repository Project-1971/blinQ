// v0.21.0: Last seen and online.
// Small boxed messages (no ratchet, so a dropped one can never break a chat). The relay hands them only to a phone that is open right now: nothing is stored, nothing is pushed.
// Privacy: my "Who sees my last seen" setting decides who gets an answer. If I choose Nobody, I do not see other people's either.
import sodium from "libsodium-wrappers";
import { RELAY } from "./relay.js";
import { pref, contacts, saveContact } from "./data.js";

const V = () => sodium.base64_variants.URLSAFE_NO_PADDING;
const FRESH = 120000, ONLINE_FOR = 75000, POLL = 40000, REPLY_GAP = 8000;
let me = null, relayOk = false, probedAt = 0, timer = null, watching = null, changed = () => {};
const online = new Map(), watchers = new Map(), replied = new Map();
const mine = () => pref("v.l", "contacts");
const direct = (c) => !!c && !c.g && !c.b && !(c.ch);

export async function init(identity, onChange) { me = identity; changed = onChange || changed; await probe(); }
async function probe() {
  probedAt = Date.now();
  try { const r = await fetch(RELAY + "/caps"); relayOk = r.ok && (await r.json()).eph === 1; } catch { relayOk = false; }
}
const usable = () => { if (!relayOk && Date.now() - probedAt > 600000) probe(); return relayOk && !!me; };

const curvePk = (id) => sodium.crypto_sign_ed25519_pk_to_curve25519(sodium.from_base64(id, V()));
const curveSk = () => sodium.crypto_sign_ed25519_sk_to_curve25519(me.sk);
export function box(to, obj) {
  const n = sodium.randombytes_buf(sodium.crypto_box_NONCEBYTES);
  const c = sodium.crypto_box_easy(sodium.from_string(JSON.stringify(obj)), n, curvePk(to), curveSk());
  return btoa(JSON.stringify({ f: me.id, e: 1, n: sodium.to_base64(n, V()), c: sodium.to_base64(c, V()) }));
}
export function unbox(d) {
  const o = JSON.parse(atob(d));
  if (o.e !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(o.f)) throw new Error("bad");
  const m = sodium.crypto_box_open_easy(sodium.from_base64(o.c, V()), sodium.from_base64(o.n, V()), curvePk(o.f), curveSk());
  return { f: o.f, p: JSON.parse(sodium.to_string(m)) };
}
const send = (to, obj) => { try { fetch(`${RELAY}/send/${to}?e=1`, { method: "POST", body: box(to, obj), keepalive: true }).catch(() => {}); } catch {} };

// Who may get an answer from me?
function allowed(f) {
  const v = mine(), c = contacts()[f];
  if (v === "none") return false;
  if (v === "all") return !c || c.state !== "blocked";
  return c?.state === "ok" && direct(c) && !c.old;
}

// A message that arrived through the relay's "live only" lane.
export function incoming(m) {
  if (!me) return;
  let o; try { o = unbox(String(m.d)); } catch { return; }
  const { f, p } = o, now = Date.now();
  if (!p || typeof p.t !== "number" || Math.abs(now - p.t) > FRESH) return;
  if (p.k === "pq") {
    if (!allowed(f) || now - (replied.get(f) || 0) < REPLY_GAP) return;
    replied.set(f, now); watchers.set(f, now);
    send(f, { k: "ps", t: now, on: 1 });
  } else if (p.k === "ps") {
    const c = contacts()[f];
    if (!direct(c) || mine() === "none") return; // hiding mine also hides theirs
    if (p.on) online.set(f, now); else online.delete(f);
    saveContact(f, { ls: Math.min(p.t, now) });
    changed(f);
  }
}

// What to show under the name: { text, on }
export function status(id) {
  const c = contacts()[id];
  if (!direct(c) || mine() === "none" || !c.pe) return { text: "", on: false };
  if (Date.now() - (online.get(id) || 0) < ONLINE_FOR) return { text: "online", on: true };
  return { text: c.ls ? ago(c.ls) : "", on: false };
}
export function ago(ts) {
  const d = new Date(ts), n = new Date(), tm = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), diff = Math.round((day(n) - day(d)) / 864e5);
  return "last seen " + (diff <= 0 ? "today at " + tm : diff === 1 ? "yesterday at " + tm : d.toLocaleDateString([], { day: "numeric", month: "short" }));
}

// Ask while a chat is open and visible. Only phones that told me they understand this (c.pe) are asked.
function query() {
  const c = watching && contacts()[watching];
  if (!c || document.hidden || !usable() || mine() === "none" || c.state !== "ok" || !direct(c) || !c.pe) return;
  send(watching, { k: "pq", t: Date.now() });
}
export function watch(id) {
  if (id === watching && timer) return;
  clearInterval(timer); timer = null; watching = id || null;
  if (!watching) return;
  query(); timer = setInterval(query, POLL);
}
// Going to the background: tell the people who just asked, so their "last seen" is exact.
export function goingAway() {
  if (!usable() || mine() === "none") return;
  const now = Date.now();
  for (const [f, t] of watchers) { if (now - t < 600000 && allowed(f)) send(f, { k: "ps", t: now, on: 0 }); else if (now - t >= 600000) watchers.delete(f); }
}
