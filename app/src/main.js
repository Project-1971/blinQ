import "./vault.js"; // must come first: it wraps localStorage
import * as vault from "./vault.js";
import "./chat-keyboard-fix.js";
import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { PushNotifications } from "@capacitor/push-notifications";
import { mput, mget, mdel, mkeys, mremap } from "./media.js";
import pkg from "../package.json";
import QRCode from "qrcode";
import logoUrl from "./qrlogo.js";
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import jsQR from "jsqr";
import { BiometricAuth } from "@aparajita/capacitor-biometric-auth";
import { loadOrCreateIdentity } from "./identity.js";
import { connect, RELAY } from "./relay.js";
import { initSignal, myBundle, myIk, startSession, encrypt, decrypt, safety, resetPeer, peerIk, hasSession } from "./signal.js";
import * as gd from "./gdrive.js";
import * as pres from "./presence.js";
import { onboarding, driveEnableScreen, backupScreen, accountType, lastBackup, accountBack, username, signupScreen, passwordScreen, deleteScreen, syncScreen } from "./account.js";
import { syncNow, syncState, syncOn } from "./sync.js";
import { contacts, saveContact, chat, saveChat, addMsg, patchMsg, myName, setMyName, pref, setPref } from "./data.js";

const $ = (i) => document.getElementById(i);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const toast = (s) => { const t = $("toast"); t.textContent = tr(s); t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 3000); };
// Everything that arrives from a peer or a QR is untrusted: check ID formats before storing.
const isUserId = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{43}$/.test(s);
const isMsgId = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(s);
const peerName = (n) => (typeof n === "string" ? n.slice(0, 30) : "");
const quoted = (r) => r && isMsgId(r.i) && { r: { i: r.i, x: String(r.x).slice(0, 80) } };
let me, cur = null, q = Promise.resolve(), stream = null;
const run = (fn) => { const p = q.then(fn); q = p.catch(() => {}); return p; }; // ratchet অবস্থা একটা একটা করে বদলায়
let curView = "list", lastMain = "list";
const MAIN = ["list", "grp", "bro", "you"];
const show = (v) => {
  for (const x of [...MAIN, "chat", "add", "pg", "info"]) $(x).hidden = x !== v;
  if (typeof clearSel === "function" && selChats.size) clearSel();
  $("tabs").hidden = !MAIN.includes(v); curView = v; if (MAIN.includes(v)) lastMain = v;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === v));
  if (v === "list") renderList(); if (v === "you") renderYou(); if (v === "grp") renderGroupsTab("g"); if (v === "bro") renderGroupsTab("b");
};

let replyTo = null, showArch = false, showLocked = false;
const GONE = "🚫 This message was deleted";
const uid = () => crypto.randomUUID().slice(0, 8);
const chatExtra = [];
// v0.21.0: every old bottom sheet is now a pop-up next to what was tapped (or next to `anchor`).
let tapEl = null;
document.addEventListener("pointerdown", (e) => { tapEl = e.target instanceof Element ? e.target : null; }, true);
function anchorOf() {
  let el = tapEl?.closest?.("button, .r, .b, .row, .tile") || tapEl;
  if (el?.closest?.("#dd, #mm, #sheet") || !el?.isConnected || !el.getBoundingClientRect().width) el = curView === "chat" && $("menu").getBoundingClientRect().width ? $("menu") : null;
  return el || { getBoundingClientRect: () => ({ left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 3, bottom: innerHeight / 3, width: 0 }) };
}
const SHEET_ICON = [[/^Delete|^Remove/, "trash"], [/^Choose photo/, "image"], [/^(Un)?[Ss]tar/, "star"], [/^Forward/, "fwd"], [/Archive/, "archive"], [/^Mark as read/, "check2"]];
const sheet = (items, anchor) => dropdown(anchor || anchorOf(), items.map(([l, f]) => { const n = String(l).replace(/^[^\p{L}\p{N}]+\s*/u, "") || l; return [n, f, (SHEET_ICON.find(([re]) => re.test(n)) || [])[1]]; }));
// v0.21.0: pop-up menu next to the thing that was tapped. Items: [label, action, icon?, tick?]. Opens upward when there is more room above.
function dropdown(anchor, items, right) {
  const d = $("dd"), r = anchor.getBoundingClientRect(), side = right ?? r.left + r.width / 2 > innerWidth / 2;
  d.innerHTML = `<div class="ddm">${items.map(([l, , i, on], k) => `<button data-i="${k}">${i ? ic(i, 20) : ""}<span>${esc(tr(l))}</span>${on ? ic("check", 18) : ""}</button>`).join("")}</div>`;
  const m = d.firstElementChild; d.hidden = false;
  const room = (up) => (up ? r.top : innerHeight - r.bottom) - 14, up = m.offsetHeight > room(false) && room(true) > room(false);
  m.style.cssText = (side ? `right:${Math.max(8, innerWidth - r.right)}px` : `left:${Math.max(8, r.left)}px`) + ";" + (up ? `bottom:${innerHeight - r.top + 6}px` : `top:${r.bottom + 6}px`) + `;max-height:${Math.max(160, room(up))}px;overflow-y:auto`;
  d.onclick = (e) => { const b = e.target.closest("button"); d.hidden = true; if (b) items[b.dataset.i][1](); };
}
// Known contact without a session (after a restore): build a new one, only if the key is unchanged.
async function renewSession(id) {
  const known = peerIk(id); if (!known || hasSession(id)) return;
  const r = await fetch(`${RELAY}/prekeys/${id}`); if (!r.ok) throw new Error("Relay " + r.status);
  const bundle = JSON.parse(await r.text()); if (bundle.ik !== known) throw new Error("Safety code changed");
  await startSession(id, bundle);
}
const tx1 = (id, obj) => run(async () => {
  if (contacts()[id]?.old) throw new Error("Add this contact again first");
  await renewSession(id);
  const e = await encrypt(id, JSON.stringify(obj));
  const r = await fetch(`${RELAY}/send/${id}`, { method: "POST", body: btoa(JSON.stringify({ f: me.id, ...e })) });
  if (r.status !== 202) throw new Error("Relay " + r.status);
});

let divAt = 0, divN = 0, fresh = true, selMode = false;
const selSet = new Set();
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a class="lk" data-u="${u}">${u}</a>`);
const fmtSize = (n) => (n < 1024 ? n + " B" : n < 1048576 ? Math.round(n / 1024) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(1) + " GB");
function bubbleBody(m) {
  if (m.d) return `<span class="tx">${esc(m.o ? "You deleted this message" : "This message was deleted")}</span>`;
  if (m.mt === "img") return `<div class="pic" data-mid="${esc(m.mid)}" style="aspect-ratio:${m.w || 4}/${m.h || 3}"></div>${m.cap ? `<span class="tx">${linkify(m.cap)}</span>` : ""}`;
  if (m.mt === "doc") return `<div class="doc" data-mid="${esc(m.mid)}" data-fn="${esc(m.fn || "file")}">${ic("file", 30)}<div><b>${esc(m.fn || "File")}</b><small>${fmtSize(m.fs || 0)}</small></div></div>`;
  if (m.mt === "voice") return voiceBody(m);
  if (m.mt === "card") return `<div class="cardm">${avatar({}, m.card.nm)}<div><b>${esc(m.card.nm)}</b><small>BlinQ contact</small></div><button class="addc" data-cid="${esc(m.card.id)}" data-ik="${esc(m.card.ik)}" data-nm="${esc(m.card.nm)}">${contacts()[m.card.id] ? "Message" : "Add"}</button></div>`;
  return `<span class="tx">${linkify(m.x)}</span>`;
}
let inCnt = 0, dnN = 0, lastCur = null;
const setDn = () => { if (dnN) $("dn").dataset.n = dnN > 99 ? "99+" : dnN; else delete $("dn").dataset.n; if (dnN) $("dn").hidden = false; };
function renderMsgs() {
  if (!cur) return;
  const cm = contacts()[cur] || {};
  const f = $("csq").value.toLowerCase(), m2 = $("msgs"), prev = m2.scrollTop, atEnd = m2.scrollHeight - m2.scrollTop - m2.clientHeight < 200;
  let last = "", side = null, out = "", dv = !divAt;
  { const inc = chat(cur).filter((x) => !x.o && !x.s).length; if (lastCur !== cur || fresh) { inCnt = inc; dnN = 0; lastCur = cur; } else if (inc > inCnt) { if (!atEnd) dnN += inc - inCnt; inCnt = inc; } setDn(); }
  for (const m of chat(cur)) {
    if (f && !m.x.toLowerCase().includes(f)) continue;
    const dl = dayLabel(m.t); if (dl !== last) { out += `<div class="dsep"><span>${esc(dl)}</span></div>`; last = dl; side = null; }
    if (!dv && !m.o && m.t >= divAt) { out += `<div class="dsep nw"><span>${divN} new message${divN > 1 ? "s" : ""}</span></div>`; dv = true; side = null; }
    if (m.s) { out += `<div class="b s">${esc(tr(m.x))}</div>`; side = null; continue; }
    const re = Object.values(m.re || {}).join(""), sk = m.o ? "me" : m.u || "them", tail = side !== sk; side = sk;
    out += `<div class="b ${m.o ? "o" : "i"}${tail ? " tail" : ""}${m.d ? " d" : ""}${selSet.has(m.i) ? " sel" : ""}" data-i="${esc(m.i)}">${cm.g && !m.o && m.u && tail ? `<div class="sn" style="color:${hue(m.u)}">${esc(memName(cm, m.u))}</div>` : ""}${m.fw ? `<div class="fwl">${ic("fwd", 12)} Forwarded</div>` : ""}${m.r ? `<div class="q" data-j="${esc(m.r.i)}">${esc(m.r.x)}</div>` : ""}${bubbleBody(m)}<span class="meta">${m.st ? ic("star", 11) + " " : ""}${m.ed ? "edited " : ""}${clock(m.t)}${m.o && !m.d ? ` <span class="${m.rd ? "rdk" : ""}">${ic(m.q || m.mq ? "clock" : m.dl ? "check2" : "check", 13)}</span>` : ""}</span>${re ? `<span class="re">${esc(re)}</span>` : ""}</div>`;
  }
  m2.innerHTML = out; hydrate();
  if (fresh) { fresh = false; const nw = m2.querySelector(".nw"); if (nw) nw.scrollIntoView({ block: "center" }); else m2.scrollTop = 1e9; } else m2.scrollTop = atEnd ? 1e9 : prev;
  $("dn").hidden = !dnN; pinBar(); markRead();
}
function openChat(id) {
  cur = id; replyTo = null; if (editing) { editing = null; $("inp").value = ""; } $("rb").hidden = true; $("csq").value = ""; $("csq").hidden = true;
  const c = contacts()[id];
  divAt = c.ur ? c.uf : 0; divN = c.ur || 0; if (c.ur) saveContact(id, { ur: 0, uf: 0 }); fresh = true; selMode = false; selSet.clear(); $("sb").hidden = true; document.querySelector("#chat footer").hidden = false; $("inp").value = c.dr || ""; syncBar();
  $("cname").textContent = c.name; $("chav").innerHTML = avatar(c, c.name); $("cabout").textContent = c.g ? groupSub(c) : isRecipient(c) ? "Channel · " + nameOf(c.own) : c.ch ? c.mem.filter((x) => x.st === "ok").length + " joined of " + c.mem.length : c.b ? c.mem.length + " recipients" : c.about || ""; $("req").hidden = c.state !== "pending" || !!c.relink; $("relink").hidden = !c.relink; $("warn").hidden = !c.warn; applyWp(c); setStatus(); pres.watch(c.g || c.b || isRecipient(c) ? null : id);
  const ro = isRecipient(c); document.querySelector("#chat footer").hidden = ro; $("rono").hidden = !ro || c.st === "inv"; $("chinv").hidden = !(ro && c.st === "inv" && !c.left);
  renderMsgs(); show("chat"); markRead();
}

async function send() {
  if (editing) return doEdit();
  const x = $("inp").value.trim(), id = cur; if (!x || !id) return;
  if (contacts()[id]?.old) return toast("Old chat from a backup. Add this contact again.");
  if (contacts()[id]?.left) return toast("You left this group");
  const msg = { i: uid(), o: 1, x, t: Date.now(), q: 1, ...(replyTo && { r: replyTo }), ...(contacts()[id]?.dis && { exp: Date.now() + contacts()[id].dis * 1000 }) };
  $("inp").value = ""; saveContact(id, { dr: "" }); syncBar(); addMsg(id, msg); replyTo = null; $("rb").hidden = true; fresh = false; renderMsgs(); $("msgs").scrollTop = 1e9; flushQ();
}
let flushing = false;
async function flushQ() {
  if (flushing || vault.locked()) return; flushing = true;
  try {
    for (const id of Object.keys(contacts())) for (const m of chat(id).filter((x) => x.o && x.q)) {
      try { await tx(id, { k: "m", i: m.i, x: m.x, n: pref("v.n", "contacts") !== "none" ? myName() : "", ...(m.r && { r: m.r }), ...(m.fw && { fw: 1 }) }); patchMsg(id, m.i, (x) => { delete x.q; }); playSent(); if (cur === id) renderMsgs(); } catch { break; } // keep this chat in order, carry on with the others
    }
    for (const id of Object.keys(contacts())) for (const m of chat(id).filter((x) => x.o && x.mq && !contacts()[id].old && !contacts()[id].left)) { try { await pushChunks(id, m.i); if (cur === id) renderMsgs(); } catch { break; } }
  } finally { flushing = false; }
}
setInterval(flushQ, 15000); addEventListener("online", flushQ);
// Export: a plain text file the person chooses to save or share (it is NOT encrypted, so the person is told).
async function exportChat(id) {
  const c = contacts()[id]; if (!confirm(t("The exported file is plain text and not encrypted. Continue?", "The exported file is plain text and not encrypted. Continue?"))) return;
  const L = chat(id).filter((m) => !m.s).map((m) => { const d = new Date(m.t), who = m.o ? "You" : c.g || c.b ? memName(c, m.u) : c.name; return `[${d.toLocaleDateString()}, ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}] ${who}: ${m.d ? "(deleted)" : m.mt ? "<" + ({ img: "photo", doc: "file " + (m.fn || ""), voice: "voice message", card: "contact" }[m.mt] || m.mt) + ">" + (m.cap ? " " + m.cap : "") : m.x}${m.ed ? " (edited)" : ""}`; });
  const text = `BlinQ chat with ${c.name}\n\n` + L.join("\n") + "\n", name = "blinq-chat-" + c.name.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 30) + ".txt";
  try {
    if (Capacitor.isNativePlatform()) { const r = await Filesystem.writeFile({ path: name, data: btoa(unescape(encodeURIComponent(text))), directory: Directory.Cache }); await Share.share({ title: name, url: r.uri }); }
    else { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" })); a.download = name; a.click(); }
  } catch (e) { if (!/cancel/i.test(String(e.message))) toast("Couldn't export: " + e.message); }
}
function chatMenu() {
  const id = cur, c = contacts()[id], set = (p) => { saveContact(id, p); openChat(id); };
  dropdown($("menu"), [
    [c.pin ? "Unpin" : "Pin", () => set({ pin: !c.pin }), "pin"],
    [c.arch ? "Unarchive" : "Archive", () => { saveContact(id, { arch: !c.arch }); show("list"); }, "archive"],
    [c.mute ? "Unmute" : "Mute", () => muteMenu(id, c), c.mute ? "bell" : "mute"],
    ["Chat theme", () => wpMenu(id), "palette"],
    [c.lock ? "Unlock chat" : "Lock chat", () => { if (!c.lock && !pinSet()) return toast(t("Set a PIN first (You → Privacy)", "Set a PIN first (You → Privacy)")); saveContact(id, { lock: c.lock ? 0 : 1 }); if (!c.lock) { cur = null; show("list"); toast(t("Chat locked. Open it from the menu → Locked chats", "Chat locked. Open it from the menu → Locked chats")); } else openChat(id); }, c.lock ? "unlock" : "lock"],
    ["Export chat", () => exportChat(id), "share"],
    ...(c.g || c.b ? (c.g && c.adm?.includes(me.id) && !c.left ? [["Disappearing messages" + (c.dis ? ": " + DIS[c.dis] : ""), () => sheet([["Off", 0], ["1 hour", 3600], ["1 day", 86400], ["7 days", 604800]].map(([l, s]) => [l, () => setDis(id, s, true)]), $("menu")), "timer"]] : []) : chatExtra.map((f) => f(id, c))),
  ], true);
}

const applyTheme = () => { document.documentElement.style.setProperty("--fs", { s: "14px", m: "16px", l: "19px" }[pref("fs", "m")] || "16px"); document.documentElement.dataset.theme = pref("theme", "dark"); statusIcons(); applyWpVar(); };
// A message is acked only after it is saved. Decryption can run just once (the ratchet moves on),
// so the decrypted payload is parked in "blinq.inbox" until handling has succeeded.
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const memInbox = new Map(), healed = new Map();
const markDone = (tag) => localStorage.setItem("blinq.done", JSON.stringify([...load("blinq.done", []), tag].slice(-500)));
function park(tag, entry) {
  memInbox.set(tag, entry);
  const all = load("blinq.inbox", {}); all[tag] = entry; localStorage.setItem("blinq.inbox", JSON.stringify(all));
}
function unpark(tag) {
  memInbox.delete(tag);
  const all = load("blinq.inbox", {}); delete all[tag]; localStorage.setItem("blinq.inbox", JSON.stringify(all));
}

// ---- v0.18.0: receipts, edit, pin ----
const ids50 = (a) => (Array.isArray(a) ? a : []).filter(isMsgId).slice(0, 50);
function gotReceipt(f, p, c) {
  if (!c || c.state !== "ok" || c.g || c.b) return; const set = new Set(ids50(p.i)), rd = p.s === "r" && pref("rr", "1") === "1"; if (!set.size || (p.s !== "d" && !rd)) return;
  const m = chat(f); let ch = false; for (const x of m) if (x.o && set.has(x.i)) { if (!x.dl) { x.dl = 1; ch = true; } if (rd && !x.rd) { x.rd = 1; ch = true; } } if (ch) saveChat(f, m);
}
// Tell the sender which of their messages I have read (only if my "Read receipts" switch is on).
function markRead() {
  const c = contacts()[cur]; if (!cur || curView !== "chat" || document.hidden || pref("rr", "1") !== "1" || !c || c.state !== "ok" || c.g || c.b) return;
  const m = chat(cur), un = m.filter((x) => !x.o && !x.s && !x.d && x.i && !x.rs); if (!un.length) return;
  un.forEach((x) => (x.rs = 1)); saveChat(cur, m); const id = cur;
  for (let i = 0; i < un.length; i += 50) tx1(id, { k: "rc", s: "r", i: un.slice(i, i + 50).map((x) => x.i) }).catch(() => {});
}
document.addEventListener("visibilitychange", () => !document.hidden && markRead());
const EDIT_MS = 15 * 60 * 1000;
const canEdit = (m) => m.o && !m.d && !m.s && !m.mt && !m.card && Date.now() - m.t < EDIT_MS;
function gotEdit(chatId, f, p) {
  if (!isMsgId(p.i)) return; patchMsg(chatId, p.i, (x) => { if (!x.o && !x.d && !x.mt && (x.u || chatId) === f) { x.x = String(p.x).slice(0, 5000); x.ed = 1; } });
}
function gotPin(chatId, f, p) {
  const c = contacts()[chatId]; if (!c || !isMsgId(p.i) || !chat(chatId).some((x) => x.i === p.i)) return;
  saveContact(chatId, { pm: p.on ? p.i : c.pm === p.i ? "" : c.pm });
}
let editing = null;
function startEdit(m) { editing = m.i; replyTo = null; $("rbt").textContent = "✎ Editing message"; $("rb").hidden = false; $("inp").value = m.x; syncBar(); $("inp").focus(); }
const stopEdit = () => { if (editing) { editing = null; $("inp").value = ""; syncBar(); } $("rb").hidden = true; };
function doEdit() {
  const id = cur, x = $("inp").value.trim(), m = chat(id).find((y) => y.i === editing); editing = null; $("rb").hidden = true; $("inp").value = ""; syncBar();
  if (!m || !x || x === m.x || !canEdit(m)) return renderMsgs();
  patchMsg(id, m.i, (y) => { y.x = x; y.ed = 1; }); renderMsgs();
  if (!m.q) tx(id, { k: "ed", i: m.i, x }).catch((er) => toast(er.message));
}
function togglePin(m) {
  const id = cur, c = contacts()[id], on = c.pm !== m.i; saveContact(id, { pm: on ? m.i : "" }); renderMsgs();
  tx(id, { k: "pn", i: m.i, on: on ? 1 : 0 }).catch((er) => toast(er.message));
}
function pinBar() {
  const c = contacts()[cur] || {}, m = c.pm && chat(cur).find((x) => x.i === c.pm && !x.d); $("pinb").hidden = !m;
  if (m) { $("pinb").dataset.i = m.i; $("pint").textContent = m.mt ? "📎 " + (m.cap || m.fn || m.mt) : m.x.slice(0, 80); }
}
async function handle(f, text) {
  const c = contacts()[f];
  if (c?.state === "blocked") return;
  if (c?.relink) { saveContact(f, { relink: 0 }); if (cur === f) setTimeout(() => openChat(f)); } // a message opened, so the session works
  const p = JSON.parse(text), k = p.k || "m";
  if (p.g || k === "gu" || k === "gl") { await gotGroup(f, p, k, c); return; }
  if (p.cn || k === "bu" || k === "br") { await gotChannel(f, p, k, c); return; }
  if (k === "m") {
    if (!c) saveContact(f, { name: peerName(p.n) || "BlinQ " + f.slice(0, 5), state: "pending" });
    addMsg(f, { i: isMsgId(p.i) ? p.i : uid(), o: 0, x: String(p.x), t: Date.now(), ...(c?.dis && { exp: Date.now() + c.dis * 1000 }), ...quoted(p.r), ...(p.fw && { fw: 1 }) });
    if (!c?.mute) playRecv(f); bump(f);
    if (c?.state === "ok" && !c.g && !c.b) tx1(f, { k: "rc", s: "d", i: [isMsgId(p.i) ? p.i : ""].filter(Boolean) }).catch(() => {}); // delivered
  } else if (k === "rc") gotReceipt(f, p, c);
  else if (k === "ed") gotEdit(f, f, p);
  else if (k === "pn") gotPin(f, f, p);
  else if (k === "re") { patchMsg(f, p.i, (x) => (x.re = { ...x.re, them: String(p.e).slice(0, 8) })); reactNote(f, f, p.i, p.e); }
  else if (k === "del") patchMsg(f, p.i, (x) => { if (!x.o) { if (x.mid) mdel("m:" + x.mid); Object.assign(x, { x: GONE, d: 1, re: {} }); } });
  else if (k === "dis" && c && [0, 3600, 86400, 604800].includes(p.s)) setDis(f, p.s, false);
  else if (k === "pf") gotProfile(f, p);
  else if (k === "mc") await gotChunk(f, p);
  else if (k === "cc") gotCard(f, p);
  cur === f ? renderMsgs() : $("list").hidden || renderList();
}

// Someone reacted to one of my messages.
function reactNote(chatId, who, mid, e) {
  const c = contacts()[chatId], m = chat(chatId).find((x) => x.i === mid);
  if (!c || !m?.o || !e || c.mute || pref(c.g ? "rg" : "rm", c.g ? "1" : "0") !== "1") return;
  if (cur === chatId && curView === "chat" && !document.hidden) return;
  const n = c.g ? memName(c, who) : c.name;
  playRecv(chatId); banner(chatId, `${String(n).slice(0, 30)} reacted ${String(e).slice(0, 8)} to your message`);
}

// Tell the user, then offer the sender a fresh session so that later messages arrive again.
async function undecryptable(f, e) {
  const c = contacts()[f];
  if (c && /identity|trust/i.test(e.message)) { saveContact(f, { warn: true }); if (cur === f) openChat(f); return toast("⚠️ Safety code changed"); }
  if (!c || c.state !== "ok" || !peerIk(f)) return askReconnect(f, c);
  if (Date.now() - (healed.get(f) || 0) < 600000) return;
  healed.set(f, Date.now());
  addMsg(f, sys("A message could not be decrypted. Ask them to send it again.")); bump(f);
  cur === f ? renderMsgs() : $("list").hidden || renderList();
  try {
    const r = await fetch(`${RELAY}/prekeys/${f}`); if (!r.ok) return;
    const bundle = JSON.parse(await r.text()); if (bundle.ik !== peerIk(f)) return;
    await startSession(f, bundle); sendProfile(f); // not awaited: it queues behind this task
  } catch {}
}

// No usable session and nothing trusted to rebuild it from: let the user decide. Never automatic.
function askReconnect(f, c) {
  if (c?.relink) return;
  saveContact(f, c ? { relink: 1 } : { name: "BlinQ " + f.slice(0, 5), state: "pending", relink: 1 });
  addMsg(f, sys("A message could not be opened. Tap Reconnect, then ask them to send it again.")); bump(f);
  if (cur === f) openChat(f); else if (!$("list").hidden) renderList();
}
async function reconnect(id) {
  try {
    const r = await fetch(`${RELAY}/prekeys/${id}`); if (!r.ok) throw new Error("The other person hasn't been online yet");
    const bundle = JSON.parse(await r.text()), known = peerIk(id);
    if (known && bundle.ik !== known) { saveContact(id, { warn: true, relink: 0 }); return openChat(id); }
    await run(() => startSession(id, bundle));
    saveContact(id, { state: "ok", relink: 0, old: 0 }); sendProfile(id); openChat(id);
    toast("Reconnected. Compare the safety code.");
  } catch (e) { toast(e.message); }
}

// Returns true when the relay may delete its copy.
async function receive(tag, envelope) {
  if (load("blinq.done", []).includes(tag)) return true;
  let entry = memInbox.get(tag) || load("blinq.inbox", {})[tag];
  if (!entry) {
    let f, t, b;
    try { ({ f, t, b } = JSON.parse(atob(envelope))); } catch { return true; }
    if (!isUserId(f) || contacts()[f]?.state === "blocked") return true;
    let text;
    try { text = await decrypt(f, t, b); } catch (e) { await undecryptable(f, e); markDone(tag); return true; }
    entry = { f, text, n: 0 };
  }
  try {
    park(tag, entry);
    await handle(entry.f, entry.text);
  } catch (e) {
    entry.n++;
    if (entry.n < 5) { try { park(tag, entry); } catch {} toast("Message not saved yet, will retry"); return false; }
    toast("A message could not be saved: " + e.message);
  }
  unpark(tag); markDone(tag);
  return true;
}
const onMsg = (m) => run(async () => {
  try { return await receive(String(m.d).slice(-48), m.d); }
  catch { return false; } // storage failure: leave it on the relay
});
const retryInbox = () => vault.locked() ? 0 : run(async () => { for (const tag of Object.keys(load("blinq.inbox", {}))) await receive(tag); });
setInterval(retryInbox, 30000);

async function addFromText(txt) {
  let d; try { d = JSON.parse(txt); if (d.v !== 1 || !isUserId(d.id) || typeof d.ik !== "string") throw 0; } catch { return toast("Invalid QR"); }
  if (d.id === me.id) return toast("This is your own QR");
  try {
    const r = await fetch(`${RELAY}/prekeys/${d.id}`); if (!r.ok) throw new Error("The other person hasn't been online yet");
    const bundle = JSON.parse(await r.text());
    if (bundle.ik !== d.ik) throw new Error("Key mismatch, possible impersonation!"); // QR-ই বিশ্বাসের উৎস
    await run(() => startSession(d.id, bundle));
    saveContact(d.id, { name: peerName(d.n) || "BlinQ " + d.id.slice(0, 5), state: "ok", old: 0 });
    toast("Contact added"); openChat(d.id); sendProfile(d.id);
  } catch (e) { toast(e.message); }
}

const stopCam = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; $("vid").hidden = true; };
// Profile sharing: "Share profile" (my QR card) and "Scan code" (camera) tabs.
function addTab(scan) {
  $("atq").classList.toggle("on", !scan); $("ats").classList.toggle("on", scan); $("apq").hidden = scan; $("aps").hidden = !scan;
  if (scan) startCam(); else { stopCam(); drawQR(); }
}
const openAdd = (scan) => { show("add"); const n = myName() || "Me"; $("aname").textContent = n; $("ahandle").textContent = myHandle() ? "@" + myHandle() : "ID: " + me.id.slice(0, 8);
  $("aav").innerHTML = avatar({ photo: pref("photo", "") }, n, 1); addTab(!!scan); };
$("atq").onclick = () => addTab(false); $("ats").onclick = () => addTab(true);
async function startCam() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    $("camhint").textContent = "Point the camera at the other person's QR";
    const v = $("vid"); v.srcObject = stream; v.hidden = false; await v.play();
    const c = document.createElement("canvas"), x = c.getContext("2d", { willReadFrequently: true });
    const tick = () => {
      if (!stream) return;
      if (v.videoWidth) {
        c.width = v.videoWidth; c.height = v.videoHeight; x.drawImage(v, 0, 0);
        const r = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
        if (r) { stopCam(); return addFromText(r.data); }
      }
      requestAnimationFrame(tick);
    };
    tick();
  } catch (e) { stopCam(); $("camhint").textContent = "The camera could not start (" + (e.name || e.message) + "). Allow the camera for BlinQ in Settings, or use Take photo or From gallery below."; }
}
const decodeFile = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const bmp = await createImageBitmap(f), s = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = bmp.width * s; c.height = bmp.height * s;
  const x = c.getContext("2d"); x.drawImage(bmp, 0, 0, c.width, c.height);
  const r = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  r ? addFromText(r.data) : toast("No QR found"); e.target.value = "";
};
$("pick").onchange = decodeFile; $("snap").onchange = decodeFile;

const qrText = () => JSON.stringify({ v: 1, id: me.id, ik: myIk(), n: pref("v.n", "contacts") === "all" ? myName() : "" });
const loadImg = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
// QR with the BlinQ logo in the middle. Error correction H (30%) so the logo never stops scanning.
async function qrCanvas(px) {
  const c = document.createElement("canvas"); await QRCode.toCanvas(c, qrText(), { width: px, margin: 1, errorCorrectionLevel: "H", color: { dark: "#000000", light: "#ffffff" } });
  try {
    const img = await loadImg(logoUrl), x = c.getContext("2d"), L = Math.round(px * 0.2), o = (px - L) / 2, pd = Math.round(px * 0.025);
    x.fillStyle = "#fff"; x.beginPath(); x.roundRect(o - pd, o - pd, L + 2 * pd, L + 2 * pd, L * 0.25); x.fill();
    const g = document.createElement("canvas"); g.width = g.height = L; const gx = g.getContext("2d"); gx.drawImage(img, 0, 0, L, L);
    const id = gx.getImageData(0, 0, L, L), d = id.data; for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = Math.round(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114); gx.putImageData(id, 0, 0);
    x.save(); x.beginPath(); x.roundRect(o, o, L, L, L * 0.22); x.clip(); x.drawImage(g, o, o, L, L); x.restore();
  } catch {}
  return c;
}
const drawQR = async () => { const c = await qrCanvas(560); $("qr").src = c.toDataURL("image/png"); };
// The saved picture is the whole card (avatar, name, @username, QR) in the current theme.
async function cardImage() {
  const light = document.documentElement.dataset.theme === "light", W = 900, H = 1180, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"), n = myName() || "Me", h = myHandle() ? "@" + myHandle() : "ID: " + me.id.slice(0, 8);
  x.fillStyle = light ? "#F5F3FF" : "#0E0D14"; x.fillRect(0, 0, W, H);
  x.fillStyle = light ? "#ECE9FA" : "#1B1930"; x.beginPath(); x.roundRect(60, 60, W - 120, H - 120, 56); x.fill();
  const cx = W / 2, ph = pref("photo", "");
  x.save(); x.beginPath(); x.arc(cx, 220, 90, 0, 7); x.clip();
  try { if (!ph) throw 0; const im = await loadImg(ph); x.drawImage(im, cx - 90, 130, 180, 180); } catch { x.fillStyle = "#4B3AA8"; x.fillRect(cx - 90, 130, 180, 180); x.fillStyle = "#fff"; x.font = "700 84px sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText((n[0] || "?").toUpperCase(), cx, 224); }
  x.restore(); x.textAlign = "center"; x.textBaseline = "alphabetic";
  x.fillStyle = light ? "#1B1630" : "#ECEAF7"; x.font = "700 56px sans-serif"; x.fillText(n, cx, 380);
  x.fillStyle = light ? "#6B6788" : "#9C98B8"; x.font = "400 38px sans-serif"; x.fillText(h, cx, 436);
  const q = await qrCanvas(640); x.fillStyle = "#fff"; x.beginPath(); x.roundRect(cx - 360, 490, 720, 720 - 120 + 20, 40); x.fill(); x.drawImage(q, cx - 320, 530, 640, 640);
  return c.toDataURL("image/png");
}
async function saveQR(share) {
  try {
    const url = await cardImage();
    if (Capacitor.isNativePlatform()) {
      const r = await Filesystem.writeFile({ path: "blinq-profile.png", data: url.split(",")[1], directory: Directory.Cache });
      await Share.share({ title: "My BlinQ profile", url: r.uri }); // share sheet: save or send
    } else { const a = document.createElement("a"); a.href = url; a.download = "blinq-profile.png"; a.click(); }
  } catch (e) { if (!/cancel/i.test(String(e.message))) toast("Couldn't save: " + e.message); }
}
$("saveqr").onclick = () => saveQR(); $("shareqr").onclick = () => saveQR(true);
// ---- v0.6.0: নতুন চেহারা (ট্যাব, You, ভাষা) ----
const lang = () => "en";
const tr = (x) => x;
const t = (_bn, en) => en;

const IC = {
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4"/>',
  chats: '<path d="M4 5h16v11H10l-5 4v-4H4z"/>',
  groups: '<circle cx="9" cy="8" r="3"/><path d="M3 19c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M17 14c2.5 0 4.5 2 4.5 5"/>',
  bcast: '<circle cx="12" cy="12" r="2"/><path d="M7.8 7.8a5.9 5.9 0 0 0 0 8.4M16.2 7.8a5.9 5.9 0 0 1 0 8.4M4.8 4.8a10.2 10.2 0 0 0 0 14.4M19.2 4.8a10.2 10.2 0 0 1 0 14.4"/>',
  you: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
  dots: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M8 8h3v3H8zM13 8h3v3h-3zM8 13h3v3H8zM13 13h3v3"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.2-4.2"/>',
  pencil: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  key: '<circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.6-1.6"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2-.6-1.2.2-2.5 1.6-2.5H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16" cy="10" r="1"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4"/>',
  mute: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4M4 4l16 16"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7"/>',
  dots2: '<circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/>',
  storage: '<path d="M8 20V5M8 5L4.5 8.5M8 5l3.5 3.5M16 4v15M16 19l-3.5-3.5M16 19l3.5-3.5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5M12 17h.01"/>',
  heart: '<path d="M12 20s-8-5-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.5C20 15 12 20 12 20z"/>',
  send: '<path d="M4 12l16-8-6 16-3-7z"/>',
  star: '<path d="M12 4l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z"/>',
  timer: '<circle cx="12" cy="13" r="7"/><path d="M12 9v4l2 2M10 3h4"/>',
  trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6"/>',
  reply: '<path d="M10 7L4 12l6 5M4 12h10a6 6 0 0 1 6 6"/>',
  share: '<path d="M12 15V4M8 8l4-4 4 4"/><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  save: '<path d="M12 4v11M8 11l4 4 4-4"/><path d="M5 19h14"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1"/>',
  check: '<path d="M5 12l4 4 10-10"/>',
  check2: '<path d="M1.5 12.5l4 4 9-10M9.5 15.5l1.5 1.5 9-10.5"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13.5" r="3.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M4 17l5-4 4 3 3-2 4 3"/>',
  file: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  fwd: '<path d="M14 7l6 5-6 5M20 12H9a5 5 0 0 0-5 5"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  play: '<path d="M8 5l11 7-11 7z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
};
const ic = (n, s = 22) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${IC[n]}</svg>`;
const avatar = (v, name, big) => {
  const k = (big ? " big" : "") + (v?.g ? " grp" : v?.b ? " bro" : "");
  return v?.photo ? `<img class="av${k}" src="${esc(v.photo)}">` : `<div class="av${k}">${v?.g || v?.b ? ic(v.g ? "groups" : "bcast", big ? 44 : 26) : esc((name || "?")[0] || "?")}</div>`;
};
const kindIcon = (v) => (v?.g ? `<span class="ki">${ic("groups", 14)}</span>` : v?.b ? `<span class="ki">${ic("bcast", 14)}</span>` : "");
const fmt = (ts) => { const d = new Date(ts); return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString([], { day: "numeric", month: "short" }); };

const TABS = [["list", "chats", "Chats", "Chats"], ["grp", "groups", "Groups", "Groups"], ["bro", "bcast", "Broadcasts", "Broadcasts"], ["you", "you", "You", "You"]];
function soon(id, icon, [b, e]) {
  $(id).innerHTML = `<div class="top"></div><h1>${esc(t(b, e))}</h1><div class="soon">${ic(icon, 56)}<h2>${esc(t("Coming soon", "Coming soon"))}</h2><p>${esc(t("This feature is coming in a future update.", "This feature is coming in a future update."))}</p></div>`;
}
function buildTabs() {
  $("tabs").innerHTML = TABS.map(([id, i, b, e]) => `<button data-t="${id}">${ic(i, 24)}<span>${esc(t(b, e))}</span></button>`).join("");
  $("tabs").onclick = (e) => { const id = e.target.closest("button")?.dataset.t; if (id) { if (id === "list") showArch = false; show(id); } };
  $("dotsb").innerHTML = ic("dots"); $("scanb").innerHTML = ic("scan"); $("addb").innerHTML = ic("plus");
  $("csb").innerHTML = ic("search"); $("menu").innerHTML = ic("dots"); syncBar();
  soon("grp", "groups", ["Groups", "Groups"]); soon("bro", "bcast", ["Broadcasts", "Broadcasts"]);
}
function applyLang() {
  document.documentElement.lang = lang();
  document.querySelectorAll("[data-l]").forEach((el) => (el.textContent = t(...el.dataset.l.split("|"))));
  document.querySelectorAll("[data-p]").forEach((el) => (el.placeholder = t(...el.dataset.p.split("|"))));
  buildTabs();
}

function renderList() {
  const f = $("sq").value.toLowerCase();
  $("chips").innerHTML = [["all", "All"], ["unread", "Unread"], ["fav", "Favourites"]].map(([k, l]) => `<button data-f="${k}" class="${lf === k ? "on" : ""}">${l}</button>`).join("");
  $("ltitle").textContent = showLocked ? t("Locked chats", "Locked chats") : showArch ? t("Archived", "Archived") : t("Chats", "Chats");
  const rows = Object.entries(contacts()).filter(([, v]) => v.state !== "blocked" && (showLocked ? !!v.lock : !v.lock) && !!v.arch === showArch).filter(([, v]) => lf === "all" || (lf === "unread" ? v.ur : v.fav))
    .map(([id, v]) => ({ id, v, m: chat(id).at(-1) }))
    .filter(({ v, m }) => !f || v.name.toLowerCase().includes(f) || m?.x.toLowerCase().includes(f))
    .sort((a, b) => !!b.v.pin - !!a.v.pin || (b.m?.t || 0) - (a.m?.t || 0))
    .map(({ id, v, m }) => `<div class="row${selChats.has(id) ? " sel" : ""}" data-id="${esc(id)}">${avatar(v, v.name)}<div class="rt"><div class="rn"><b>${kindIcon(v)}${v.pin ? "📌 " : ""}${v.fav ? "⭐ " : ""}${esc(v.name)}${v.state === "pending" ? esc(" " + tr("(request)")) : ""}</b><small>${m ? fmt(m.t) : ""}</small></div><div class="rn"><small class="pv">${v.dr && cur !== id ? `<span class="dft">Draft:</span> ${esc(v.dr)}` : (m?.o && !m.d ? ic(m.q ? "clock" : "check", 12) + " " : "") + (v.g && m?.u ? esc(memName(v, m.u)) + ": " : "") + esc(m ? tr(m.x) : "")}</small>${v.mute ? ic("bell", 14) : ""}${v.ur ? `<span class="bdg">${v.ur > 99 ? "99+" : v.ur}</span>` : ""}</div></div></div>`);
  $("rows").innerHTML = rows.join("") || `<div class="soon">${ic(showArch ? "archive" : "chats", 48)}<h3>${esc(tr(showArch ? "Archive is empty" : lf !== "all" ? "Nothing here" : "No chats yet"))}</h3><p>${esc(tr(showArch ? "Swipe a chat left to archive it." : lf !== "all" ? "No chats match this filter." : "Tap + to add a contact, or scan a friend's code."))}</p></div>`;
  document.querySelectorAll("#rows .row").forEach((r) => (r.onclick = () => { if (lpDone) { lpDone = false; return; } selChats.size ? toggleChat(r.dataset.id) : openChat(r.dataset.id); }));
}
// ---- chat list selection: press and hold ----
const selChats = new Set(); let lpTimer = null, lpDone = false, lpXY = null;
const listTop = () => $("list").querySelector(".top:not(#lsb)");
function clearSel() { selChats.clear(); $("lsb").hidden = true; listTop().hidden = false; }
function toggleChat(id) { selChats.has(id) ? selChats.delete(id) : selChats.add(id); $("lsn").textContent = selChats.size; $("lsb").hidden = !selChats.size; listTop().hidden = !!selChats.size; renderList(); }
$("rows").addEventListener("pointerdown", (e) => { const r = e.target.closest(".row"); if (!r) return; lpXY = [e.clientX, e.clientY]; clearTimeout(lpTimer); lpTimer = setTimeout(() => { lpDone = true; if (navigator.vibrate) navigator.vibrate(15); toggleChat(r.dataset.id); }, 450); });
let rsw = null;
$("rows").addEventListener("pointerdown", (e) => { const r = e.target.closest(".row"); rsw = r && !selChats.size ? { r, x: e.clientX, y: e.clientY, d: 0, on: false } : null; });
$("rows").addEventListener("pointermove", (e) => {
  if (lpXY && Math.hypot(e.clientX - lpXY[0], e.clientY - lpXY[1]) > 10) clearTimeout(lpTimer);
  if (!rsw) return; const dx = e.clientX - rsw.x, dy = e.clientY - rsw.y;
  if (!rsw.on) { if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.5) { rsw.on = true; clearTimeout(lpTimer); try { rsw.r.setPointerCapture(e.pointerId); } catch {} } else return; }
  const W = rsw.r.offsetWidth || 360; rsw.th = W * 0.5; rsw.d = Math.max(-W * 0.7, Math.min(W * 0.7, dx)); rsw.r.style.setProperty("--sx", rsw.d + "px");
  const c = contacts()[rsw.r.dataset.id] || {}; rsw.r.dataset.hint = rsw.d < 0 ? (c.arch ? "Unarchive" : "Archive") : c.pin ? "Unpin" : "Pin"; rsw.r.dataset.sw = rsw.d < 0 ? "l" : "r"; const go = Math.abs(rsw.d) >= rsw.th; if (go && !rsw.go && navigator.vibrate) navigator.vibrate(15); rsw.go = go; rsw.r.dataset.go = go ? "1" : "";
});
const endRsw = () => {
  if (!rsw) return; const { r, d, on, th } = rsw; rsw = null; if (!on) return; lpDone = true;
  const id = r.dataset.id, c = contacts()[id];
  if (Math.abs(d) >= th && c) { saveContact(id, d < 0 ? { arch: !c.arch } : { pin: !c.pin }); renderList(); } else { r.style.removeProperty("--sx"); delete r.dataset.sw; delete r.dataset.go; }
};
$("rows").addEventListener("pointerup", endRsw); $("rows").addEventListener("pointercancel", endRsw);
for (const ev of ["pointerup", "pointercancel", "pointerleave"]) $("rows").addEventListener(ev, () => { clearTimeout(lpTimer); setTimeout(() => (lpDone = false), 80); }); // the click that follows a long press is ignored
$("rows").addEventListener("contextmenu", (e) => e.preventDefault());
const selIds = () => [...selChats].filter((id) => contacts()[id]);
const allHave = (k) => selIds().every((id) => contacts()[id][k]);
$("lsx").onclick = () => { clearSel(); renderList(); };
$("lsp").onclick = () => { const on = !allHave("pin"); selIds().forEach((id) => saveContact(id, { pin: on })); clearSel(); renderList(); };
$("lsf").onclick = () => { const on = !allHave("fav"); selIds().forEach((id) => saveContact(id, { fav: on })); clearSel(); renderList(); };
$("lsm").onclick = () => {
  const set = (v) => { selIds().forEach((id) => saveContact(id, { mute: v })); clearSel(); renderList(); };
  if (allHave("mute")) return set(false);
  sheet([["8 hours", () => set(Date.now() + 288e5)], ["1 week", () => set(Date.now() + 6048e5)], ["Always", () => set(1)]]);
};
$("lsd").onclick = () => {
  const ids = selIds(); if (!ids.length) return;
  if (!confirm(`Delete ${ids.length} chat${ids.length > 1 ? "s" : ""}? Messages and media on this phone are erased. Contacts stay.`)) return;
  ids.forEach((id) => { chat(id).forEach((x) => x.mid && mdel("m:" + x.mid)); saveChat(id, []); });
  clearSel(); renderList();
};
$("lsa").onclick = () => sheet([[showArch ? "Unarchive" : "Archive", () => { const on = !showArch; selIds().forEach((id) => saveContact(id, { arch: on })); clearSel(); renderList(); }], ["Mark as read", () => { selIds().forEach((id) => saveContact(id, { ur: 0, uf: 0 })); clearSel(); renderList(); }]]);
$("lsp").innerHTML = ic("pin"); $("lsm").innerHTML = ic("mute"); $("lsf").innerHTML = ic("star"); $("lsd").innerHTML = ic("trash"); $("lsa").innerHTML = ic("dots2");

// প্রোফাইল শেয়ার
const profilePayload = () => { const v = (k) => pref("v." + k, "contacts") !== "none"; return { k: "pf", pe: 1, a: v("a") ? pref("about", "") : "", p: v("p") ? pref("photo", "") : "", ...(v("n") && { n: myName() }) }; };
// A failed send is retried when the connection is back (rekey list).
const sendProfile = (id) => tx(id, profilePayload()).catch(() => { try { setPref("rekey", JSON.stringify([...new Set([...JSON.parse(pref("rekey", "[]")), id])])); } catch {} });
function dayWord(ts) {
  const d = new Date(ts), n = new Date(), tm = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), diff = Math.round((day(n) - day(d)) / 864e5);
  return diff <= 0 ? "Today, " + tm : diff === 1 ? "Yesterday, " + tm : d.toLocaleDateString([], { day: "numeric", month: "short" }) + ", " + tm;
}
// Under the name in a chat: "online", "last seen …", or the About text.
function setStatus() {
  if (curView !== "chat" || !cur) return;
  const c = contacts()[cur]; if (!c || c.g || c.b || isRecipient(c)) return;
  const s = pres.status(cur);
  $("cabout").textContent = s.text || c.about || ""; $("cabout").dataset.on = s.on ? "1" : "";
}
const broadcastProfile = () => Object.entries(contacts()).filter(([, c]) => c.state === "ok" && !c.g && !c.b).forEach(([id]) => sendProfile(id));
function gotProfile(f, p) {
  const c = contacts()[f], u = {};
  if (!c) { u.name = (p.n && String(p.n).slice(0, 30)) || "BlinQ " + f.slice(0, 5); u.state = "pending"; }
  if (p.pe) u.pe = 1; // this contact's app understands Last seen
  if (typeof p.a === "string") u.about = p.a.slice(0, 60);
  if (typeof p.p === "string") u.photo = p.p.length <= 40000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.p) ? p.p : "";
  if (p.n) { u.pname = String(p.n).slice(0, 30); if (c && !c.renamed) u.name = u.pname; }
  saveContact(f, u);
}
chatExtra.push((id, c) => [t("Rename", "Rename"), () => { const n = prompt(t("New name", "New name"), c.name); if (n && n.trim()) { saveContact(id, { name: n.trim().slice(0, 30), renamed: true }); openChat(id); } }, "pencil"]);

// You ট্যাব ও পেজ
let curPg = null, photoTmp = "";
function card(p, items, nochev) {
  const c = document.createElement("div"); c.className = "card";
  items.forEach(({ i, l, v, f, nc }) => { const r = document.createElement("div"); r.className = "r"; r.innerHTML = `${i ? ic(i) : ""}<span class="l">${esc(l)}</span>${v ? `<span class="v">${esc(v)}</span>` : ""}${f && !nochev && !nc && v !== "On" && v !== "Off" ? ic("chev", 18) : ""}`; if (f) r.onclick = f; c.append(r); });
  p.append(c);
}
const ME = [
  [["key", ["Account", "Account"], "account"], ["lock", ["Privacy", "Privacy"], "privacy"], ["chats", ["Chats", "Chats"], "chatsp"], ["palette", ["Appearance", "Appearance"], "appearance"], ["bell", ["Notifications", "Notifications"], "notif"], ["storage", ["Storage and data", "Storage and data"], "storage"]],
  [["help", ["Help and feedback", "Help and feedback"], "help"], ["heart", ["Invite a friend", "Invite a friend"], "invite"]],
];
function youMenu(f) {
  const q = f.toLowerCase(); $("ym").innerHTML = "";
  ME.forEach((g) => { const items = g.filter(([, [b, e]]) => !q || t(b, e).toLowerCase().includes(q)).map(([i, [b, e], k]) => ({ i, l: t(b, e), f: () => (k === "invite" ? saveQR() : openPg(k)) })); if (items.length) card($("ym"), items); });
}
const myHandle = () => username() || pref("handle", ""); // Private accounts keep theirs on this phone only
const copyId = () => navigator.clipboard?.writeText(me.id).then(() => toast(t("Copied", "Copied")), () => {});
function renderYou() {
  const name = myName() || t("Set your name", "Set your name"), about = pref("about", "");
  $("you").innerHTML = `<div class="top"><button class="cb" id="ys">${ic("search")}</button><span></span><button class="cb" id="yq">${ic("scan")}</button><button class="cb" id="ye">${ic("pencil")}</button></div>
<input id="ysq" class="sq" hidden placeholder="${esc(t("Search settings", "Search settings"))}">
<div class="prof">${about ? `<div class="note">${esc(about)}</div>` : ""}<div id="yav">${avatar({ photo: pref("photo", "") }, name, 1)}</div><h2>${esc(name)}</h2><small id="idl">${myHandle() ? "@" + esc(myHandle()) : "ID: " + esc(me.id.slice(0, 8)) + "…"}</small></div><div id="ym"></div>`;
  $("ys").onclick = () => { $("ysq").hidden = !$("ysq").hidden; $("ysq").value = ""; youMenu(""); };
  $("ysq").oninput = (e) => youMenu(e.target.value);
  $("yq").onclick = () => openAdd(false);
  $("ye").onclick = $("yav").onclick = () => openPg("edit");
  $("idl").onclick = copyId; youMenu("");
}
const VIS = () => ({ all: t("Everyone", "Everyone"), contacts: t("Contacts only", "Contacts only"), none: t("Nobody", "Nobody") });
// A choice opens its own page (a list from the top) instead of a menu from the bottom.
let chooseBack = null;
function choose(title, opts, current, pick) {
  chooseBack = curPg;
  PG.choose = [[title, title], (b) => card(b, opts.map(([v, l]) => ({ l, v: current !== null && String(v) === String(current) ? "✓" : "", f: () => { openPg(chooseBack); pick(v); } })), true)];
  openPg("choose");
}
const visRow = (k, l) => ({ l, v: VIS()[pref("v." + k, "contacts")], f: () => choose(l, Object.entries(VIS()), pref("v." + k, "contacts"), (x) => { setPref("v." + k, x); broadcastProfile(); refreshPg(); }) });
const optSheet = (opts, key, title, dflt) => choose(title, opts, pref(key, dflt), (v) => { setPref(key, v); refreshPg(); applyTheme(); applyLang(); });
const AL = () => [[0, t("Immediately", "Immediately")], [30, t("30 seconds", "30 seconds")], [60, t("1 minute", "1 minute")], [300, t("5 minutes", "5 minutes")]];
const onOff = (k) => (pref(k, "0") === "1" ? t("On", "On") : t("Off", "Off"));
async function turnOnEnc() {
  if (!pinSet()) return toast(t("Set a PIN first", "Set a PIN first"));
  if (!confirm(t("Chats, contacts and keys on this phone will be encrypted with your PIN. If you forget the PIN, this data cannot be recovered. A 8-digit PIN is much stronger than 4 digits. Continue?", "Chats, contacts and keys on this phone will be encrypted with your PIN. If you forget the PIN, this data cannot be recovered. A 8-digit PIN is much stronger than 4 digits. Continue?"))) return;
  const pin = prompt(t("Enter your PIN", "Enter your PIN")) || ""; if (!(await verifyPin(pin))) return toast(t("Wrong PIN", "Wrong PIN"));
  try { await vault.enable(pin); await mremap(); toast(t("Data encryption is on", "Data encryption is on")); } catch (e) { toast("Could not turn on: " + e.message); }
  refreshPg();
}
async function turnOffEnc(quiet) {
  if (!quiet && !(await verifyPin(prompt(t("Enter your PIN", "Enter your PIN")) || ""))) return toast(t("Wrong PIN", "Wrong PIN"));
  try { if (vault.disable()) { await mremap(); vault.finishDisable(); } if (!quiet) toast(t("Data encryption is off", "Data encryption is off")); } catch (e) { toast("Could not turn off: " + e.message); }
  refreshPg();
}
async function changePin() {
  if (pinSet() && !(await verifyPin(prompt(t("Current PIN", "Current PIN")) || ""))) return toast(t("Wrong PIN", "Wrong PIN"));
  const p = prompt(t("New PIN (4-8 digits)", "New PIN (4-8 digits)"));
  if (!/^\d{4,8}$/.test(p || "")) return toast(t("Enter a 4-8 digit PIN", "Enter a 4-8 digit PIN"));
  try { await setPin(p, await vault.rewrap(p)); } catch (e) { return toast("PIN not changed: " + e.message); } toast(t("PIN set", "PIN set")); refreshPg();
}
async function offPin() { if (!(await verifyPin(prompt("PIN") || ""))) return toast(t("Wrong PIN", "Wrong PIN")); if (vault.encrypted()) await turnOffEnc(true); setPref("pin", ""); setPref("bio", "0"); setPref("plen", "0"); refreshPg(); }
async function toggleBio() {
  if (!pinSet()) return toast(t("Set a PIN first", "Set a PIN first"));
  if (pref("bio", "0") === "1") { setPref("bio", "0"); return refreshPg(); }
  try {
    if (!(await BiometricAuth.checkBiometry()).isAvailable) return toast(t("Biometric not available on this phone", "Biometric not available on this phone"));
    await BiometricAuth.authenticate({ reason: t("Verify", "Verify") }); setPref("bio", "1"); refreshPg();
  } catch { toast(t("Biometric failed", "Biometric failed")); }
}
const PG = {
  account: [["Account", "Account"], (b) => card(b, [{ i: "key", l: t("Your ID", "Your ID"), v: me.id.slice(0, 10) + "…", f: copyId }, { l: "Account type", v: accountType() === "permanent" ? "Permanent" : "Private" }, ...(username() ? [{ l: "Username", v: username() }, { l: "Contact sync", v: syncState(), f: () => syncScreen(me, () => refreshPg()) }, { l: "Change password", f: () => passwordScreen(me, () => refreshPg()) }, { l: "Log out", f: logout }, { l: "Delete account", f: () => deleteScreen(me, () => refreshPg()) }] : [{ l: "Create username account", f: () => signupScreen(me, () => refreshPg()) }])])],
  privacy: [["Privacy", "Privacy"], (b) => {
    card(b, [visRow("n", t("Who sees my name", "Who sees my name")), visRow("p", t("Who sees my photo", "Who sees my photo")), visRow("a", t("Who sees my About", "Who sees my About")), visRow("l", t("Who sees my last seen", "Who sees my last seen")), { l: "If you choose Nobody, you will not see other people's last seen either" }]);
    card(b, [
      { i: "lock", l: t("App lock (PIN)", "App lock (PIN)"), v: pinSet() ? t("On", "On") : t("Off", "Off"), f: () => choose(t("App lock (PIN)", "App lock (PIN)"), [["set", t("Set / change PIN", "Set / change PIN")], ...(pinSet() ? [["off", t("Turn off PIN", "Turn off PIN")]] : [])], null, (v) => (v === "set" ? changePin() : offPin())) },
      { l: t("Biometric", "Biometric"), v: onOff("bio"), f: toggleBio },
      { l: t("Auto-lock", "Auto-lock"), v: (AL().find(([s]) => String(s) === pref("al", "30")) || [])[1], f: () => optSheet(AL(), "al", t("Auto-lock", "Auto-lock"), "30") },
      { l: t("Encrypt data on this phone", "Encrypt data on this phone"), v: vault.encrypted() ? "On" : "Off", f: () => (vault.encrypted() ? turnOffEnc() : turnOnEnc()) },
      { l: t("10 wrong PINs erase all data", "10 wrong PINs erase all data") },
    ]);
    card(b, [{ l: t("Read receipts", "Read receipts"), v: pref("rr", "1") === "1" ? "On" : "Off", f: () => { setPref("rr", pref("rr", "1") === "1" ? "0" : "1"); refreshPg(); } }, { l: t("If off, you will not see others' read receipts either", "If off, you will not see others' read receipts either") }]);
    card(b, [{ l: t("Blocked contacts", "Blocked contacts"), v: String(Object.values(contacts()).filter((c) => c.state === "blocked").length), f: () => openPg("blocked") }]);
  }],
  blocked: [["Blocked contacts", "Blocked contacts"], (b) => {
    const l = Object.entries(contacts()).filter(([, c]) => c.state === "blocked").map(([id, c]) => ({ l: c.name, v: t("Unblock", "Unblock"), f: () => { saveContact(id, { state: "ok" }); refreshPg(); } }));
    l.length ? card(b, l) : (b.innerHTML = `<p class="empty">${esc(t("No blocked contacts", "No blocked contacts"))}</p>`);
  }],
  chatsp: [["Chats", "Chats"], (b) => card(b, [{ l: t("Archived chats", "Archived chats"), f: () => { showArch = true; show("list"); } }])],
  appearance: [["Appearance", "Appearance"], (b) => card(b, [
    { i: "palette", l: t("Theme", "Theme"), v: pref("theme", "dark") === "dark" ? t("Dark", "Dark") : t("Light", "Light"), f: () => optSheet([["dark", t("Dark", "Dark")], ["light", t("Light", "Light")]], "theme", t("Theme", "Theme"), "dark") },
    { l: t("Font size", "Font size"), v: { s: "Small", m: "Medium", l: "Large" }[pref("fs", "m")], f: () => optSheet([["s", "Small"], ["m", "Medium"], ["l", "Large"]], "fs", t("Font size", "Font size"), "m") },
  ])],
  notif: [["Notifications", "Notifications"], (b) => {
    const yes = (k, d) => pref(k, d) === "1", flip = (k, d) => { setPref(k, yes(k, d) ? "0" : "1"); refreshPg(); };
    const tone = (k, title) => ({ l: "Sound", v: TONE_NAMES[pref(k, pref("tone", "chime"))], f: () => choose(title, Object.entries(TONE_NAMES), pref(k, pref("tone", "chime")), (x) => { setPref(k, x); beep(TONES[x]); refreshPg(); }) });
    const onM = pref("nm", pref("snd", "1"));
    b.insertAdjacentHTML("beforeend", '<h4 class="sec">Message notifications</h4>');
    card(b, [{ i: "bell", l: "Show notifications", v: onM === "1" ? "On" : "Off", f: () => { setPref("nm", onM === "1" ? "0" : "1"); refreshPg(); } }, tone("tone", "Message sound"), { l: "Reaction notifications", v: yes("rm", "0") ? "On" : "Off", f: () => flip("rm", "0") }]);
    b.insertAdjacentHTML("beforeend", '<h4 class="sec">Group notifications</h4>');
    card(b, [{ l: "Show notifications", v: yes("ng", "1") ? "On" : "Off", f: () => flip("ng", "1") }, tone("tg", "Group sound"), { l: "Reaction notifications", v: yes("rg", "1") ? "On" : "Off", f: () => flip("rg", "1") }]);
    b.insertAdjacentHTML("beforeend", '<h4 class="sec">Broadcast notifications</h4>');
    card(b, [{ l: "Show notifications", v: yes("nb", "1") ? "On" : "Off", f: () => flip("nb", "1") }, tone("tb", "Broadcast sound")]);
    b.insertAdjacentHTML("beforeend", '<h4 class="sec">Other</h4>');
    card(b, [{ l: "Sent sound", v: pref("sndsent", "1") === "1" ? "On" : "Off", f: () => { setPref("sndsent", pref("sndsent", "1") === "1" ? "0" : "1"); refreshPg(); } }, { l: "Push notifications", v: pushStatus(), f: pushToggle }]);
  }],
  storage: [["Storage and data", "Storage and data"], (b) => {
    const ids = Object.keys(contacts());
    card(b, [{ l: t("Chats", "Chats"), v: String(ids.length) }, { l: t("Messages", "Messages"), v: String(ids.reduce((n, id) => n + chat(id).length, 0)) }, { l: t("Clear all chats", "Clear all chats"), f: () => confirm(t("All messages will be deleted. Sure?", "All messages will be deleted. Sure?")) && (ids.forEach((id) => { chat(id).forEach((x) => x.mid && mdel("m:" + x.mid)); saveChat(id, []); }), refreshPg()) }]);
    card(b, [{ l: t("Back up to a file", "Back up to a file"), v: "Last: " + lastBackup(), f: () => backupScreen(() => refreshPg()) }, ...(gd.available() ? [{ l: "Google Drive backup", v: gd.enabled() ? "On" : "Off", f: () => openPg("gdrive") }] : [])]);
    card(b, [{ l: t("Delete all data", "Delete all data"), f: () => confirm("All chats, contacts and keys will be erased. Sure?") && wipe() }]);
  }],
  gdrive: [["Google Drive backup", "Google Drive backup"], (b) => {
    const type = accountType(), on = gd.enabled(), files = pref("gdfiles", "0") === "1", at = +pref("gdat", "0"), err = pref("gderr", ""), days = +pref("gdfreq", "1"), size = +pref("gdsize", "0");
    const st = !on ? "off" : err ? "bad" : !at || Date.now() - at > 3 * days * 864e5 ? "warn" : "ok";
    const T = { off: ["Back up to Google Drive", "Keep your chats safe. They are encrypted with your password before they leave this phone."], ok: ["Automatic backups are on", `Your chats${files ? " and files" : ""} are backed up to your Google Drive ${days === 7 ? "every week" : "every day"}.`], bad: ["Backup needs attention", err], warn: [at ? "Backup is overdue" : "Waiting for the first backup", at ? "Open BlinQ with a connection, or tap Back up now." : "Tap Back up now to start."] }[st];
    const badge = { ok: '<path d="M5 12.5l4.2 4.2L19 7"/>', warn: '<path d="M12 6v8M12 18v.4"/>', bad: '<path d="M12 6v8M12 18v.4"/>', off: '<path d="M7 12h10"/>' }[st];
    b.insertAdjacentHTML("beforeend", `<div class="gdh"><div class="gdc"><svg class="cloud" viewBox="0 0 112 80"><defs><linearGradient id="gdg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#d4ccff"/></linearGradient></defs><path d="M30 70H84a18 18 0 0 0 2-35.9A26 26 0 0 0 36 31 19.5 19.5 0 0 0 30 70z" fill="url(#gdg)"/></svg><span class="gdb ${st}"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${badge}</svg></span></div><h2>${esc(T[0])}</h2><p>${esc(T[1])}</p>${on && at ? `<div class="gdp">${ic("clock", 15)}<span>Last backup: ${esc(dayWord(at))}${size ? " · " + fmtSize(size) : ""}</span></div>` : ""}<button class="gdbtn" id="gdgo">${on ? "Back up now" : "Turn on"}</button></div>`);
    const go = b.querySelector("#gdgo");
    go.onclick = async () => {
      if (!on) return driveEnableScreen(() => refreshPg(), type);
      go.classList.add("busy"); go.innerHTML = '<span class="sp"></span>Backing up…';
      try { await gd.backupNow(type); toast("Backup saved to Google Drive"); } catch (e) { toast(String(e.message || e).slice(0, 80)); }
      if (curPg === "gdrive") refreshPg();
    };
    if (!on) { b.insertAdjacentHTML("beforeend", '<small class="gdn">Saved in a hidden folder of your own Google Drive. Google cannot read it, and you need the password to restore.</small>'); return; }
    card(b, [{ i: "storage", l: "Backup settings", v: `${days === 7 ? "Weekly" : "Daily"} · ${files ? "Chats and files" : "Chats only"}`, f: () => openPg("gdset") }]);
    b.insertAdjacentHTML("beforeend", `<div class="card"><div class="r"><span class="l">Backup size</span><span class="v">${size ? fmtSize(size) : "–"}</span></div><div class="r" id="gdq" hidden><span class="l">Google account storage</span><span class="v"></span></div><div class="gdbar" id="gdqb" hidden><i></i></div></div>`);
    gd.quota().then((q) => {
      const r = curPg === "gdrive" && b.querySelector("#gdq"); if (!r) return;
      r.hidden = false; r.querySelector(".v").textContent = q.limit ? `${fmtSize(q.usage)} of ${fmtSize(q.limit)}` : fmtSize(q.usage);
      if (q.limit) { const bar = b.querySelector("#gdqb"); bar.hidden = false; bar.firstElementChild.style.width = Math.min(100, (q.usage / q.limit) * 100) + "%"; }
    }).catch(() => {});
    card(b, [
      { i: "trash", l: "Delete backup from Drive", f: async () => { if (!confirm("Delete the backup that is saved in your Google Drive?")) return; try { await gd.removeRemote(); toast("Deleted from Google Drive"); } catch (e) { toast(String(e.message || e).slice(0, 80)); } if (curPg === "gdrive") refreshPg(); } },
      { i: "mute", l: "Turn off", f: () => { if (confirm("Turn off Google Drive backup? The backup already in your Drive stays there.")) { gd.disable(); refreshPg(); } } },
    ]);
    b.insertAdjacentHTML("beforeend", '<small class="gdn">Encrypted with your backup password. Google cannot read it. You need the password to restore.</small>');
  }],
  gdset: [["Backup settings", "Backup settings"], (b) => {
    const files = pref("gdfiles", "0") === "1";
    card(b, [
      { l: "Frequency", v: pref("gdfreq", "1") === "7" ? "Weekly" : "Daily", f: () => optSheet([["1", "Daily"], ["7", "Weekly"]], "gdfreq", "Frequency", "1") },
      { l: "What to back up", v: files ? "Chats and files" : "Chats only", f: () => optSheet([["0", "Chats only"], ["1", "Chats and files"]], "gdfiles", "What to back up", "0") },
      ...(files ? [{ l: "Files only on Wi-Fi", v: pref("gdwifi", "1") === "1" ? "On" : "Off", f: () => { setPref("gdwifi", pref("gdwifi", "1") === "1" ? "0" : "1"); refreshPg(); } }] : []),
    ]);
    b.insertAdjacentHTML("beforeend", `<small class="gdn">Chats means messages and contacts.${files ? " Files are photos, voice messages and documents, and can make the backup large." : ""} A backup runs when you open BlinQ and one is due.</small>`);
  }],
  help: [["Help and feedback", "Help and feedback"], (b) => card(b, [{ i: "help", l: t("Version", "Version"), v: "v" + pkg.version }, { l: "BlinQ", v: t("Encrypted messaging", "Encrypted messaging") }])],
  edit: [["Profile", "Profile"], (b) => {
    const name = myName() || "", ab = pref("about", ""), hd = myHandle(), perm = !!username();
    b.innerHTML = `<div class="prof"><div id="epw">${avatar({ photo: pref("photo", "") }, name || "?", 1)}</div><button id="eph" class="lnk">${esc(t("Edit photo", "Edit photo"))}</button></div><div id="epc"></div><input type="file" id="ef" accept="image/*" hidden>`;
    card($("epc"), [{ l: t("Name", "Name"), v: name || t("Add", "Add"), f: () => openField("name") }, { l: t("About", "About"), v: ab || t("Add", "Add"), f: () => openField("about") },
      { l: t("Username", "Username"), v: hd ? "@" + hd : t("Add", "Add"), f: perm ? undefined : () => openField("handle") }, { l: "ID", v: me.id.slice(0, 8) + "…", f: copyId, nc: 1 }]);
    $("eph").onclick = () => sheet([[t("Choose photo", "Choose photo"), () => $("ef").click()], ...(pref("photo", "") ? [[t("Remove photo", "Remove photo"), () => { setPref("photo", ""); broadcastProfile(); openPg("edit"); }]] : [])]);
    $("ef").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const bmp = await createImageBitmap(f), s = Math.min(bmp.width, bmp.height), c = document.createElement("canvas");
      c.width = c.height = 256; const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, 256, 256);
      // Sharp, but small enough for contacts to accept (limit 40,000 characters).
      let q = 0.88, d = c.toDataURL("image/jpeg", q);
      while (d.length > 38000 && q > 0.4) d = c.toDataURL("image/jpeg", (q -= 0.08));
      setPref("photo", d); broadcastProfile(); e.target.value = ""; openPg("edit");
    };
  }],
  field: [["Edit", "Edit"], (b) => {
    const F = { name: ["Name", 30, myName(), (v) => setMyName(v)], about: ["About", 60, pref("about", ""), (v) => setPref("about", v)],
      handle: ["Username", 20, pref("handle", ""), (v) => { v = v.toLowerCase().replace(/^@/, ""); if (v && !/^[a-z0-9_]{3,20}$/.test(v)) return "Username: 3-20 letters, numbers or _"; setPref("handle", v); }] }[fieldKey];
    $("pgt").textContent = t(F[0], F[0]);
    b.innerHTML = `<div class="card form"><label>${esc(t(F[0], F[0]))}<input id="fi" maxlength="${F[1]}" autocapitalize="none" autocorrect="off"></label></div><div style="padding:0 16px"><button id="fs" style="width:100%">${esc(t("Save", "Save"))}</button></div>`;
    $("fi").value = F[2] || ""; $("fi").focus();
    const go = () => { const err = F[3]($("fi").value.trim()); if (err) return toast(err); broadcastProfile(); toast(t("Saved", "Saved")); openPg("edit"); };
    $("fs").onclick = go; $("fi").onkeydown = (e) => e.key === "Enter" && go();
  }],
};
let fieldKey = "name";
const openField = (k) => { fieldKey = k; openPg("field"); };
function openPg(k) { curPg = k; const [[b, e], fn] = PG[k]; $("pgt").textContent = t(b, e); $("pgb").innerHTML = ""; fn($("pgb")); show("pg"); }
const refreshPg = () => curPg && openPg(curPg);

$("dotsb").onclick = () => dropdown($("dotsb"), [[showLocked ? t("Chats", "Chats") : t("Locked chats", "Locked chats"), async () => { if (showLocked) { showLocked = false; return renderList(); } if (!pinSet()) return toast(t("Set a PIN first (You → Privacy)", "Set a PIN first (You → Privacy)")); if (!(await verifyPin(prompt(t("Enter your PIN", "Enter your PIN")) || ""))) return toast(t("Wrong PIN", "Wrong PIN")); showLocked = true; showArch = false; renderList(); }, showLocked ? "chats" : "lock"], [showArch ? t("Chats", "Chats") : t("Archived chats", "Archived chats"), () => { showArch = !showArch; renderList(); }, showArch ? "chats" : "archive"], [t("Add contact", "Add contact"), () => openAdd(false), "plus"], ["New group", () => newGroupPanel("g"), "groups"]], true);
$("shareqr").innerHTML = ic("share", 24); $("saveqr").innerHTML = ic("save", 24);
$("scanb").onclick = () => openAdd(false);
$("addb").onclick = () => openAdd(true);
$("sq").oninput = renderList;
$("csb").onclick = () => { $("csq").hidden = !$("csq").hidden; $("csq").value = ""; renderMsgs(); };
$("csq").oninput = renderMsgs;
$("menu").onclick = chatMenu;
$("msgs").onclick = (e) => { const b = e.target.closest(".b"); if (b) msgMenu(b.dataset.i); };
$("pinb").onclick = () => jump($("pinb").dataset.i);
$("rbx").onclick = () => { replyTo = null; $("rb").hidden = true; stopEdit(); };
$("back").onclick = () => { cur = null; show("list"); };
$("back2").onclick = () => { stopCam(); show(lastMain); };
$("pgback").onclick = () => goBack();
$("snd").onclick = send;
$("inp").onkeydown = (e) => { if (e.key === "Enter") send(); };
$("acc").onclick = () => { saveContact(cur, { state: "ok" }); $("req").hidden = true; sendProfile(cur); };
$("blk").onclick = $("rlb").onclick = () => { saveContact(cur, { state: "blocked", relink: 0 }); cur = null; show("list"); };
$("rl").onclick = () => reconnect(cur);
$("chacc").onclick = () => acceptChannel(cur); $("chdec").onclick = () => declineChannel(cur);

// ---- v0.4.0: নিরাপত্তা ----
const DIS = { 3600: "1 hour", 86400: "1 day", 604800: "7 days" };
// Permanent accounts only. Contacts and settings come back with Sign in; chats do not.
async function logout() {
  let note = "";
  try { if (syncOn()) await syncNow(me, "now"); else note = "Contact sync is off, so contacts will NOT come back. "; } catch { note = "Contacts could not be saved to the server just now, so they may not come back. "; }
  if (confirm(note + "Log out? Chats, media and keys on this phone are erased. Sign in again to get contacts and settings back (not old chats).")) wipe();
}
const wipe = () => { localStorage.clear(); indexedDB.deleteDatabase("blinq-media"); setTimeout(() => location.reload(), 300); };
const pinSet = () => !!pref("pin", "");
const rnd = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
async function hashPin(pin, salt) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 200000, hash: "SHA-256" }, k, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}
async function setPin(p, alsoStore) { const s = rnd(), h = await hashPin(p, s); if (alsoStore) alsoStore(); setPref("pin", s + ":" + h); setPref("plen", p.length); }
async function verifyPin(p) { const [s, h] = pref("pin", ":").split(":"); return !!p && (await hashPin(p, s)) === h; }
let bootUnlocked = null;
const unlock = () => { setPref("fails", "0"); $("lock").hidden = true; if (bootUnlocked) { bootUnlocked(); bootUnlocked = null; } purge(); };
let pinBuf = "";
const dots = () => ($("dots").textContent = "●".repeat(pinBuf.length) || "—");
async function tryBio() { if (pref("bio", "0") !== "1" || vault.locked()) return; try { await BiometricAuth.authenticate({ reason: "Unlock BlinQ" }); unlock(); } catch {} }
function lock() { if (!pinSet()) return; if (showLocked) { showLocked = false; renderList(); } $("lock").hidden = false; buildKp(); pinBuf = ""; dots(); $("lerr").textContent = ""; $("bio").hidden = pref("bio", "0") !== "1" || vault.locked(); tryBio(); }

// Disappearing messages মেসেজ
function purge() {
  if (vault.locked()) return;
  const n = Date.now();
  Object.entries(contacts()).forEach(([id, c]) => { if (c.mute > 1 && c.mute < n) saveContact(id, { mute: false }); });
  for (const id of Object.keys(contacts())) { const m = chat(id), k = m.filter((x) => !x.exp || x.exp > n); if (k.length !== m.length) { m.filter((x) => x.mid && x.exp && x.exp <= n).forEach((x) => mdel("m:" + x.mid)); saveChat(id, k); } }
  if (cur) renderMsgs(); if (!$("list").hidden) renderList();
}
function setDis(id, s, mine) {
  saveContact(id, { dis: s });
  addMsg(id, { i: uid(), o: 0, s: 1, x: "⏳ Disappearing messages: " + (DIS[s] || "Off"), t: Date.now() });
  if (mine) tx(id, { k: "dis", s }).catch((e) => toast(e.message));
  if (cur === id) renderMsgs();
}
chatExtra.push((id, c) => ["Disappearing messages" + (c.dis ? ": " + DIS[c.dis] : ""), () => sheet([["Off", 0], ["1 hour", 3600], ["1 day", 86400], ["7 days", 604800]].map(([l, s]) => [l, () => setDis(id, s, true)]), $("menu")), "timer"]);
chatExtra.push((id, c) => ["Safety code", () => { const s = safety(id); alert(s ? `You and ${c.name}'s code (must be identical on both phones):\n\n${s}\n\nCompare in person or by phone.` : "Code not ready yet, exchange a message first."); }, "key"]);

$("unl").onclick = async () => {
  if (await verifyPin(pinBuf)) {
    if (vault.locked() && !(await vault.unlock(pinBuf))) { $("lerr").textContent = "Could not unlock the data. Try again."; pinBuf = ""; dots(); return; }
    if (!plen()) setPref("plen", pinBuf.length); if (vault.encrypted()) { try { vault.migrate(); mremap(); } catch {} } return unlock();
  }
  const n = +pref("fails", "0") + 1; setPref("fails", n);
  if (n >= 10) return wipe();
  $("lerr").textContent = `Wrong PIN (${10 - n} tries left)`; pinBuf = ""; dots();
};
const plen = () => +pref("plen", "0");
function buildKp() { $("kp").innerHTML = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "⌫", "0", plen() ? "" : "✓"].map((k) => (k ? `<button data-k="${k}">${k}</button>` : "<span></span>")).join(""); }
buildKp();
$("kp").onclick = (e) => {
  const k = e.target.dataset?.k; if (!k) return;
  if (k === "✓") return $("unl").click();
  pinBuf = k === "⌫" ? pinBuf.slice(0, -1) : pinBuf.length < 8 ? pinBuf + k : pinBuf; dots();
  if (plen() && pinBuf.length === plen()) $("unl").click();
};
$("bio").onclick = tryBio;
$("wrs").onclick = () => { resetPeer(cur); saveContact(cur, { warn: false }); $("warn").hidden = true; alert("Old key removed. Scan their QR again and compare the safety code."); };
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); $("cover").hidden = false; }
  else { $("cover").hidden = true; if (pinSet() && Date.now() - hiddenAt >= +pref("al", "30") * 1000) lock(); }
});
setInterval(purge, 15000);

// ---- v0.7.0 ----
const TONES = { chime: [[880, 0], [1318, 0.12]], pop: [[660, 0]], drop: [[988, 0], [740, 0.1]] };
const TONE_NAMES = { chime: "Chime", pop: "Pop", drop: "Drop" };
let actx;
const audio = () => (actx ||= new (window.AudioContext || window.webkitAudioContext)());
document.addEventListener("pointerdown", () => audio().resume?.(), { once: true });
function beep(notes, vol = 0.18) {
  try {
    const c = audio(), t0 = c.currentTime;
    notes.forEach(([f, dt]) => {
      const o = c.createOscillator(), g = c.createGain(); o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, t0 + dt); g.gain.linearRampToValueAtTime(vol, t0 + dt + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.28);
      o.connect(g); g.connect(c.destination); o.start(t0 + dt); o.stop(t0 + dt + 0.3);
    });
  } catch {}
}
const isGroup = (id) => !!contacts()[id]?.g, isChan = (id) => !!contacts()[id]?.ch;
const showOn = (id) => (isChan(id) ? pref("nb", "1") : isGroup(id) ? pref("ng", "1") : pref("nm", pref("snd", "1"))) === "1";
const playRecv = (id) => showOn(id) && beep(TONES[isChan(id) ? pref("tb", pref("tone", "chime")) : isGroup(id) ? pref("tg", pref("tone", "chime")) : pref("tone", "chime")] || TONES.chime);
const playSent = () => pref("sndsent", "1") === "1" && beep([[1046, 0]], 0.08);

const applyIns = () => { try { const [a, b] = window.BlinqNative.insets().split(","); const r = document.documentElement.style; r.setProperty("--sat", a + "px"); r.setProperty("--sab", b + "px"); } catch {} };
const statusIcons = () => { try { window.BlinqNative.setDark(pref("theme", "dark") === "dark"); } catch {} };

function goBack() {
  if (!$("lock").hidden) return true;
  if (accountBack()) return true;
  if (rec) { recFinish(false); return true; }
  if (selMode) { endSelect(); return true; }
  for (const [id, fn] of [["mm", closeMM], ["emp", () => ($("emp").hidden = true)], ["att", () => ($("att").hidden = true)], ["fw", () => ($("fw").hidden = true)], ["pv", () => ($("pv").hidden = true)], ["vw", () => ($("vw").hidden = true)]]) if (!$(id).hidden) { fn(); return true; }
  if (curView === "info") { openChat(cur); return true; }
  if (!$("dd").hidden) { $("dd").hidden = true; return true; }
  if (!$("sheet").hidden) { $("sheet").hidden = true; return true; }
  if (stream) { stopCam(); return true; }
  if (curView === "chat" && !$("csq").hidden) { $("csb").click(); return true; }
  if (curView === "pg") { if (curPg === "choose") openPg(chooseBack); else if (curPg === "field") openPg("edit"); else if (curPg === "blocked") openPg("privacy"); else if (curPg === "gdrive") openPg("storage"); else if (curPg === "gdset") openPg("gdrive"); else if (["starred", "media", "wp"].includes(curPg)) openInfo(cur); else show("you"); return true; }
  if (curView === "add") { stopCam(); show(lastMain); return true; }
  if (curView === "chat") { cur = null; show("list"); return true; }
  if (curView !== "list") { show("list"); return true; }
  if (selChats.size) { clearSel(); renderList(); return true; }
  if (showArch) { showArch = false; renderList(); return true; }
  return false;
}
App.addListener("backButton", () => { if (!goBack()) App.exitApp(); });
// Swipe in from the left edge = Back (never exits the app).
let sw = null;
document.addEventListener("touchstart", (e) => { const t0 = e.touches[0]; sw = e.touches.length === 1 && t0.clientX < 24 ? { x: t0.clientX, y: t0.clientY, t: Date.now() } : null; }, { passive: true });
document.addEventListener("touchend", (e) => {
  const s0 = sw; sw = null; if (!s0) return;
  const t0 = e.changedTouches[0], dx = t0.clientX - s0.x, dy = Math.abs(t0.clientY - s0.y);
  if (dx > 70 && dy < 60 && dx > dy * 2 && Date.now() - s0.t < 700 && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) goBack();
}, { passive: true });

// ---- v0.8.0: chat screen ----
const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const EMOJI_SRC = "😀😃😄😁😆😅😂🤣😊😇🙂🙃😉😌😍🥰😘😗😙😚😋😛😜🤪😝🤑🤗🤭🤫🤔🤐🤨😐😑😶😏😒🙄😬🤥😔😪🤤😴😷🤒🤕🤢🤮🤧🥵🥶🥴😵🤯🤠🥳😎🤓🧐😕😟🙁😮😯😲😳🥺😦😧😨😰😥😢😭😱😖😣😞😓😩😫🥱😤😡😠🤬😈👿💀💩🤡👻👽🤖🎃👋🤚✋🖖👌🤏✌️🤞🤟🤘🤙👈👉👆👇👍👎✊👊🤛🤜👏🙌👐🤲🤝🙏💅💪👀🧠❤️🧡💛💚💙💜🖤🤍🤎💔💕💞💓💗💖💘💝💯🔥✨🌟⭐🎉🎊🎁🏆⚽🎮🎵🎶☕🍕🍔🍟🍰🌹🌈☀️🌙🚀✅❌⚡💡📌📷";
const EMOJI = (typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter().segment(EMOJI_SRC)].map((x) => x.segment) : Array.from(EMOJI_SRC)).filter((x) => x.trim());
function picker(cb, keep) {
  const p = $("emp");
  p.innerHTML = `<div class="epn">${EMOJI.map((e) => `<button>${e}</button>`).join("")}</div>`; p.hidden = false;
  p.onclick = (e) => { const b = e.target.closest("button"); if (!b) { p.hidden = true; return; } cb(b.textContent); if (!keep) p.hidden = true; };
}
function dayLabel(ts) { const d = new Date(ts); return d.toDateString() === new Date().toDateString() ? "Today" : d.toDateString() === new Date(Date.now() - 864e5).toDateString() ? "Yesterday" : d.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" }); }
function clock(ts) { return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }

async function sendMsg(id, x, extra = {}) {
  const msg = { i: uid(), o: 1, x, t: Date.now(), ...extra, ...(contacts()[id]?.dis && { exp: Date.now() + contacts()[id].dis * 1000 }) };
  await tx(id, { k: "m", i: msg.i, x, n: pref("v.n", "contacts") !== "none" ? myName() : "", ...(msg.fw && { fw: 1 }) });
  addMsg(id, msg); return msg;
}
function startReply(m) { replyTo = { i: m.i, x: m.x.slice(0, 80) }; $("rbt").textContent = "↩ " + replyTo.x; $("rb").hidden = false; $("inp").focus(); }
const copyMsg = (m) => ((m.mt === "img" && !m.cap) || ["voice", "doc", "card"].includes(m.mt) ? toast("Nothing to copy") : navigator.clipboard?.writeText(m.cap || m.x)).then(() => toast("Copied"), () => toast("Couldn't copy"));
function react(m, e) {
  const id = cur, on = m.re?.me === e;
  patchMsg(id, m.i, (x) => { x.re = { ...x.re }; if (on) delete x.re.me; else x.re.me = e; });
  tx(id, { k: "re", i: m.i, e: on ? "" : e }).catch((er) => toast(er.message)); renderMsgs();
}
function delMenu(m) {
  const id = cur;
  sheet([["Delete for me", () => { if (m.mid) mdel("m:" + m.mid); saveChat(id, chat(id).filter((x) => x.i !== m.i)); renderMsgs(); }],
    ...(m.o && !m.d ? [["Delete for everyone", () => tx(id, { k: "del", i: m.i }).then(() => { patchMsg(id, m.i, (x) => { if (x.mid) mdel("m:" + x.mid); Object.assign(x, { x: "You deleted this message", d: 1, re: {} }); }); renderMsgs(); }).catch((er) => toast(er.message))]] : [])], document.querySelector(`#msgs .b[data-i="${CSS.escape(m.i)}"]`) || undefined);
}
const moreMenu = (m) => sheet([["Forward", () => fwPick(m)], [m.st ? "Unstar" : "Star", () => { patchMsg(cur, m.i, (x) => (x.st = !x.st)); renderMsgs(); }]]);
function fwPick(m) {
  const list = Object.entries(contacts()).filter(([, c]) => c.state === "ok"); if (!list.length) return toast("No contacts to forward to");
  const sel = new Set(), p = $("fw");
  const draw = () => { p.innerHTML = `<header><button id="fwx">✕</button><b>Forward to</b><button id="fwgo" ${sel.size ? "" : "disabled"}>Send${sel.size ? " (" + sel.size + ")" : ""}</button></header>${list.map(([id, c]) => `<div class="row${sel.has(id) ? " on" : ""}" data-id="${esc(id)}">${avatar(c, c.name)}<div class="rt"><b>${esc(c.name)}</b></div>${sel.has(id) ? ic("check", 20) : ""}</div>`).join("")}`; p.hidden = false; };
  draw();
  p.onclick = async (e) => {
    if (e.target.closest("#fwx")) { p.hidden = true; return; }
    if (e.target.closest("#fwgo")) { p.hidden = true; for (const id of sel) { try { for (const mm of [].concat(m)) await (mm.mt === "img" && !mm.d ? sendImage(id, await mget("m:" + mm.mid), mm.w, mm.h, mm.cap || "", { fw: 1 }) : mm.mt === "doc" && !mm.d ? sendDoc(id, mm.mid, mm.fn, mm.fs, mm.mime, { fw: 1 }) : mm.mt === "voice" ? sendVoice(id, (await mget("m:" + mm.mid)).split(",")[1], mm.ns, mm.dur, mm.wf, { fw: 1 }) : mm.mt === "card" ? sendCard(id, mm.card, { fw: 1 }) : sendMsg(id, mm.x, { fw: 1 })); } catch (er) { toast("Couldn't send: " + er.message); } } toast("Forwarded"); if (cur) renderMsgs(); return; }
    const r = e.target.closest(".row"); if (!r) return; const id = r.dataset.id;
    sel.has(id) ? sel.delete(id) : sel.size < 5 ? sel.add(id) : toast("You can select up to 5 chats"); draw();
  };
}
function closeMM() { $("mm").hidden = true; $("mm").innerHTML = ""; }
function openMsgMenu(i, el) {
  const m = chat(cur).find((x) => x.i === i); if (!m || m.s) return;
  const r = el.getBoundingClientRect(), mine = !!m.o, mm = $("mm");
  const items = m.d ? [["Delete", "trash", () => delMenu(m), 1]] : [["Reply", "reply", () => startReply(m)], ["Copy", "copy", () => copyMsg(m)], ["Forward", "fwd", () => fwPick(m)], [m.st ? "Unstar" : "Star", "star", () => toggleStar(m)], ...(canEdit(m) && !isRecipient(contacts()[cur]) ? [["Edit", "pencil", () => startEdit(m)]] : []), ...(isRecipient(contacts()[cur]) ? [] : [[contacts()[cur]?.pm === m.i ? "Unpin" : "Pin", "pin", () => togglePin(m)]]), ["Select", "check", () => startSelect(m)], ["Delete", "trash", () => delMenu(m), 1]];
  mm.innerHTML = `<div class="mmw" style="${mine ? `right:${innerWidth - r.right}px;align-items:flex-end` : `left:${r.left}px;align-items:flex-start`}">${m.d ? "" : `<div class="ebar">${QUICK.map((e) => `<button data-e="${e}" class="${m.re?.me === e ? "sel" : ""}">${e}</button>`).join("")}<button data-e="+" class="pl">${ic("plus", 20)}</button></div>`}<div class="bclone" style="width:${r.width}px">${el.outerHTML}</div><div class="mlist">${items.map(([l, ico, , red], k) => `<button data-k="${k}" class="${red ? "red" : ""}"><span>${esc(l)}</span>${ic(ico, 20)}</button>`).join("")}</div></div>`;
  mm.hidden = false; hydrate(mm);
  const w = mm.firstElementChild, bar = w.querySelector(".ebar"), sat = parseFloat(document.documentElement.style.getPropertyValue("--sat")) || 0;
  w.style.top = Math.max(sat + 8, Math.min(r.top - (bar ? bar.offsetHeight + 8 : 0), innerHeight - w.offsetHeight - 12)) + "px";
  mm.onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return closeMM();
    if (b.dataset.e === "+") return picker((em) => { closeMM(); react(m, em); });
    if (b.dataset.e) { closeMM(); return react(m, b.dataset.e); }
    if (b.dataset.k) { const it = items[+b.dataset.k]; closeMM(); it[2](); }
  };
}
let lp = null;
$("msgs").onclick = null;
$("msgs").addEventListener("pointerdown", (e) => {
  const el = e.target.closest(".b"); if (!el || !el.dataset.i) return;
  const st = { el, x: e.clientX, y: e.clientY, mode: "", d: 0 };
  st.t = setTimeout(() => { if (!st.mode) { st.mode = "lp"; navigator.vibrate?.(15); openMsgMenu(el.dataset.i, el); } }, 380); lp = st;
});
$("msgs").addEventListener("pointermove", (e) => {
  if (!lp || lp.mode === "lp") return;
  const dx = e.clientX - lp.x, dy = e.clientY - lp.y;
  if (!lp.mode) {
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { clearTimeout(lp.t); lp = null; return; }
    if (dx > 10 && dx > Math.abs(dy)) { clearTimeout(lp.t); lp.mode = "sw"; } else if (Math.abs(dx) > 10) { clearTimeout(lp.t); lp = null; return; }
  }
  if (lp.mode === "sw") { lp.d = Math.min(Math.max(dx, 0), 90); lp.el.style.transform = `translateX(${lp.d}px)`; }
});
const endLp = () => {
  if (!lp) return; clearTimeout(lp.t); const { el, mode, d } = lp; lp = null;
  if (mode === "sw") { el.style.transition = "transform .15s"; el.style.transform = ""; setTimeout(() => (el.style.transition = ""), 170); if (d >= 60) { const m = chat(cur).find((x) => x.i === el.dataset.i); if (m && !m.d) startReply(m); } }
};
$("msgs").addEventListener("pointerup", endLp); $("msgs").addEventListener("pointercancel", endLp);

function syncBar() {
  const has = $("inp").value.trim().length > 0;
  $("snd").innerHTML = ic(has ? "send" : "mic", 22); $("cam2").hidden = has;
  $("plus").innerHTML = ic("plus", 26); $("emo").innerHTML = ic("smile", 22); $("cam2").innerHTML = ic("camera", 24);
}
$("inp").oninput = syncBar;
$("snd").onclick = () => { if ($("inp").value.trim()) send(); };
$("cam2").onclick = () => $("pcam").click();
$("emo").onclick = () => picker((e) => { const i = $("inp"); i.setRangeText(e, i.selectionStart, i.selectionEnd, "end"); syncBar(); }, true);
$("plus").onclick = () => { $("att").innerHTML = `<div class="ap">${[["image", "Photos", "p"], ["camera", "Camera", "c"], ["file", "Document", "d"], ["you", "Contact", "k"]].map(([i, l, a]) => `<button data-a="${a}">${ic(i, 28)}<span>${l}</span></button>`).join("")}</div>`; $("att").hidden = false; };
$("att").onclick = (e) => { $("att").hidden = true; const b = e.target.closest("button"); if (!b) return; if (b.dataset.a === "p") $("pimg").click(); else if (b.dataset.a === "c") $("pcam").click(); else if (b.dataset.a === "d") $("pdoc").click(); else if (b.dataset.a === "k") ccPick(); else toast("Coming soon"); };

function wpTile(dark) {
  const P = { be: '<path d="M4 6h16v10H11l-5 4v-4H4z"/><path d="M8 11q4 3 8 0M9.5 13l-.6 1.4M12 13.6v1.6M14.5 13l.6 1.4"/>', ey: '<path d="M3 11q9 8 18 0"/><path d="M6.5 14.2l-1.8 2.4M12 15.8v3M17.5 14.2l1.8 2.4"/>', lk: IC.lock, ky: IC.key, sh: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>', ht: IC.heart, st: IC.star, sp: '<path d="M12 3v6M12 15v6M3 12h6M15 12h6"/>', qb: '<circle cx="11" cy="11" r="7"/><path d="M15.5 15.5l4 4"/>', dt: '<circle cx="12" cy="12" r="2.5"/>' };
  const pos = [["be", 16, 20, -10, 1.3], ["lk", 108, 14, 12, 1.1], ["ht", 188, 28, -8, 1.1], ["ky", 58, 86, 18, 1.1], ["ey", 142, 92, -6, 1.3], ["sh", 12, 148, 8, 1.1], ["qb", 92, 158, -14, 1.2], ["st", 172, 158, 14, 1.0], ["sp", 130, 204, 0, 0.8], ["dt", 40, 208, 0, 0.9], ["be", 196, 204, 10, 1.0]];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240"><g fill="none" stroke="${dark ? "#fff" : "#4B3AA8"}" stroke-opacity="${dark ? 0.055 : 0.09}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${pos.map(([k, x, y, r, s]) => `<g transform="translate(${x} ${y}) scale(${s}) rotate(${r} 12 12)">${P[k]}</g>`).join("")}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
function applyWpVar() { document.documentElement.style.setProperty("--wp", wpTile(pref("theme", "dark") === "dark")); }
function applyWp(c) { const m = $("msgs"); m.style.backgroundColor = (c.wp ?? pref("wp", "")) || ""; m.style.backgroundImage = (c.nop ?? (pref("nop", "0") === "1")) ? "none" : ""; }
function wpMenu(id) { cur = id; openPg("wp"); }
const disMenu = (id) => sheet([["Off", 0], ["1 hour", 3600], ["1 day", 86400], ["7 days", 604800]].map(([l, s]) => [l, () => { setDis(id, s, true); openInfo(id); }]));
function showSafety(id) { const s = safety(id), c = contacts()[id]; alert(s ? `Your and ${c.name}'s safety code (must be identical on both phones):\n\n${s}\n\nCompare in person or by phone.` : "Code not ready yet, exchange a message first."); }
function openInfo(id) {
  if (contacts()[id]?.g || contacts()[id]?.b) return openGroupInfo(id);
  const c = contacts()[id], b = $("infob"); cur = id;
  b.innerHTML = `<div class="prof">${c.about ? `<div class="note">${esc(c.about)}</div>` : ""}${avatar(c, c.name, 1)}<h2>${esc(c.name)}</h2><small>ID: ${esc(id.slice(0, 8))}…</small></div><div class="tiles"><button id="i-s">${ic("search")}<span>Search</span></button><button id="i-m">${ic("bell")}<span>${c.mute ? "Unmute" : "Mute"}</span></button></div>`;
  card(b, [{ i: "image", l: "Media", v: String(chat(id).filter((m) => m.mt === "img" && !m.d).length), f: () => openPg("media") }, { i: "star", l: "Starred", v: String(chat(id).filter((m) => m.st).length), f: () => openPg("starred") }, { i: "palette", l: "Chat theme", f: () => wpMenu(id) }, { i: "timer", l: "Disappearing messages", v: c.dis ? DIS[c.dis] : "Off", f: () => disMenu(id) }, { i: "lock", l: "Safety code", f: () => showSafety(id) }]);
  card(b, [{ l: c.fav ? "Remove from Favourites" : "Add to Favourites", f: () => { saveContact(id, { fav: !c.fav }); openInfo(id); } }, { l: "Clear chat", f: () => confirm("Clear this chat?") && (chat(id).forEach((x) => x.mid && mdel("m:" + x.mid)), saveChat(id, []), openInfo(id)) }]);
  card(b, [{ l: "Block " + c.name, f: () => confirm("Block " + c.name + "?") && (saveContact(id, { state: "blocked" }), (cur = null), show("list")) }]);
  $("i-s").onclick = () => { openChat(id); $("csq").hidden = false; $("csq").focus(); };
  $("i-m").onclick = () => muteMenu(id, c);
  show("info");
}
PG.starred = [["Starred", "Starred"], (b) => { const l = chat(cur).filter((m) => m.st).map((m) => ({ i: "star", l: m.x.slice(0, 80), v: clock(m.t), f: () => openChat(cur) })); l.length ? card(b, l) : (b.innerHTML = '<p class="empty">No starred messages</p>'); }];
$("infoback").onclick = () => openChat(cur);
$("infoedit").onclick = () => { const n = prompt("New name", contacts()[cur].name); if (n?.trim()) { saveContact(cur, { name: n.trim().slice(0, 30), renamed: true }); openInfo(cur); } };
$("chhd").onclick = $("chav").onclick = () => openInfo(cur);

// ---- v0.9.0: photos ----
const imgCache = new Map(), CHUNK = 24000;
function hydrate(root = document) {
  paintV();
  root.querySelectorAll(".pic[data-mid]").forEach(async (el) => {
    const mid = el.dataset.mid; let u = imgCache.get(mid);
    if (!u) { u = await mget("m:" + mid); if (!u) return; if (imgCache.size > 30) imgCache.clear(); imgCache.set(mid, u); }
    el.style.backgroundImage = `url("${u}")`;
  });
}
async function shrink(file, max = 1280, q = 0.68) {
  const bmp = await createImageBitmap(file), s = Math.min(1, max / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").drawImage(bmp, 0, 0, w, h);
  return { url: c.toDataURL("image/jpeg", q), w, h };
}
// ছবি টুকরো করে (প্রতিটি আলাদা এনক্রিপ্টেড মেসেজ) পাঠানো হয়, প্রাপকের ফোনে জোড়া লাগে
// Media is saved first, then sent in chunks. If the network drops, the message stays queued and resumes from the last chunk.
const dsx = (id) => (contacts()[id]?.dis ? { exp: Date.now() + contacts()[id].dis * 1000 } : {});
const nmx = () => (pref("v.n", "contacts") !== "none" ? myName() : "");
async function pushChunks(id, i) {
  const m = chat(id).find((x) => x.i === i); if (!m?.mq) return;
  const url = await mget("m:" + m.mid); if (!url) { patchMsg(id, i, (x) => { delete x.mq; delete x.mqn; }); return; }
  const b64 = url.split(",")[1], total = Math.ceil(b64.length / CHUNK);
  for (let q = m.mqn || 0; q < total; q++) { await tx(id, { k: "mc", i: m.mid, q, c: total, d: b64.slice(q * CHUNK, (q + 1) * CHUNK), ...(q === 0 && m.mq) }); patchMsg(id, i, (x) => { x.mqn = q + 1; }); }
  patchMsg(id, i, (x) => { delete x.mq; delete x.mqn; });
}
async function queueMedia(id, msg, mq) {
  addMsg(id, { ...msg, mq }); if (cur === id) { fresh = false; renderMsgs(); $("msgs").scrollTop = 1e9; }
  try { await pushChunks(id, msg.i); playSent(); } catch (e) { toast(/fetch|network|load failed|Relay 5/i.test(e.message) ? "No connection. It will be sent when you are online." : e.message); }
  if (cur === id) renderMsgs();
}
async function sendImage(id, url, w, h, caption = "", extra = {}) {
  const mid = uid() + uid(); await mput("m:" + mid, url);
  await queueMedia(id, { i: uid(), o: 1, x: caption || "📷 Photo", cap: caption, t: Date.now(), mt: "img", mid, w, h, ...extra, ...dsx(id) }, { w, h, cap: caption.slice(0, 500), nm: nmx(), ...(extra.fw && { fw: 1 }) });
}
async function gotChunk(f, p, gid) {
  if (!isMsgId(p.i) || !Number.isInteger(p.q) || !Number.isInteger(p.c) || p.c < 1 || p.c > 40 || p.q < 0 || p.q >= p.c || typeof p.d !== "string" || p.d.length > 30000) return;
  if (!gid && !contacts()[f]) saveContact(f, { name: (p.nm && String(p.nm).slice(0, 30)) || "BlinQ " + f.slice(0, 5), state: "pending" });
  const c = contacts()[gid || f]; if (c.state === "blocked") return;
  const key = `c:${f}:${p.i}:`; await mput(key + p.q, p.d);
  if (p.q === 0) await mput(key + "meta", { w: p.w | 0, h: p.h | 0, cap: String(p.cap || "").slice(0, 500), fw: p.fw ? 1 : 0, dt: ["doc", "voice"].includes(p.dt) ? p.dt : "img", dur: Math.min(p.dur | 0, 120), ns: Math.min(p.ns | 0, 1.5e6), wf: Array.isArray(p.wf) ? p.wf.slice(0, 48).map((v) => v & 31) : [], fn: String(p.fn || "").slice(0, 80), mime: String(p.mime || "").slice(0, 60) });
  const have = (await mkeys(key)).filter((k) => !String(k).endsWith("meta")).length; if (have < p.c) return;
  const meta = (await mget(key + "meta")) || {}; let b64 = ""; for (let n = 0; n < p.c; n++) b64 += (await mget(key + n)) || "";
  for (let n = 0; n < p.c; n++) await mdel(key + n); await mdel(key + "meta");
  if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length > 1.2e6) return;
  const isDoc = meta.dt === "doc", isV = meta.dt === "voice", mime = isV ? "audio/x-adpcm" : isDoc ? (/^[a-z]+\/[a-z0-9.+-]+$/i.test(meta.mime || "") ? meta.mime : "application/octet-stream") : "image/jpeg", mid = f.slice(0, 6) + p.i; if (chat(gid || f).some((x) => x.mid === mid)) return; await mput("m:" + mid, `data:${mime};base64,` + b64);
  addMsg(gid || f, { i: uid(), o: 0, ...(gid && { u: f }), t: Date.now(), mid, ...(isV ? { x: "🎤 Voice message", mt: "voice", dur: meta.dur, ns: meta.ns, wf: meta.wf } : isDoc ? { x: "📄 " + (meta.fn || "File"), mt: "doc", fn: meta.fn, fs: Math.round(b64.length * 0.75), mime } : { x: meta.cap || "📷 Photo", cap: meta.cap || "", mt: "img", w: meta.w, h: meta.h }), ...(meta.fw && { fw: 1 }), ...(c.dis && { exp: Date.now() + c.dis * 1000 }) });
  if (!c.mute) playRecv(gid || f); bump(gid || f);
}
async function pickImage(file) {
  if (!file || !cur) return;
  try {
    const { url, w, h } = await shrink(file), pv = $("pv");
    pv.innerHTML = `<img src="${url}"><div class="pvb"><input id="pvc" maxlength="300" placeholder="Add a caption"><button id="pvs">Send</button></div><button id="pvx" class="pvx">✕</button>`; pv.hidden = false;
    pv.onclick = async (e) => {
      if (e.target.closest("#pvx")) { pv.hidden = true; return; }
      if (!e.target.closest("#pvs")) return;
      const cap = $("pvc").value.trim(), id = cur; pv.hidden = true; toast("Sending photo…");
      try { await sendImage(id, url, w, h, cap); if (cur === id) renderMsgs(); playSent(); } catch (er) { toast("Couldn't send: " + er.message); }
    };
  } catch { toast("Couldn't read that photo"); }
}
$("pimg").onchange = $("pcam").onchange = (e) => { pickImage(e.target.files[0]); e.target.value = ""; };
let noClick = 0;
$("vw").onclick = () => ($("vw").hidden = true);
$("msgs").addEventListener("pointerup", () => { if (lp?.mode === "sw") noClick = Date.now() + 300; }, true);

// ---- v0.10.0 ----
const WP_COLORS = [["", "Default"], ["#0d2b25", "Green"], ["#0f2233", "Blue"], ["#241a35", "Purple"], ["#2b1620", "Wine"], ["#2a2415", "Olive"], ["#14202b", "Slate"], ["#1a1a1a", "Black"], ["#3a2a55", "Violet"], ["#12302f", "Teal"]];
PG.wp = [["Chat theme", "Chat theme"], (b) => {
  const c0 = contacts()[cur], id = cur, sel = { wp: c0.wp ?? pref("wp", ""), nop: c0.nop ?? (pref("nop", "0") === "1") };
  b.innerHTML = `<div class="wpv" id="wpv"><div class="b i tail"><span class="tx">Hello!</span><span class="meta">10:30</span></div><div class="b o tail"><span class="tx">Hi! How are you?</span><span class="meta">10:31 ${ic("check", 13)}</span></div></div><div class="wpg" id="wpg"></div><div class="wpa"><label><input type="checkbox" id="wpp"> Doodle pattern</label><button id="wps1">Set for this chat</button><button id="wps2" class="alt">Set for all chats</button></div>`;
  const paint = () => { const v = $("wpv"); v.style.backgroundColor = sel.wp || ""; v.style.backgroundImage = sel.nop ? "none" : ""; $("wpp").checked = !sel.nop; $("wpg").innerHTML = WP_COLORS.map(([c, n]) => `<button class="sw${sel.wp === c ? " on" : ""}" data-c="${c}" title="${n}" style="${c ? `background:${c}` : ""}">${sel.wp === c ? ic("check", 20) : ""}</button>`).join(""); };
  paint();
  $("wpg").onclick = (e) => { const s = e.target.closest(".sw"); if (s) { sel.wp = s.dataset.c; paint(); } };
  $("wpp").onchange = (e) => { sel.nop = !e.target.checked; paint(); };
  $("wps1").onclick = () => { saveContact(id, { wp: sel.wp, nop: sel.nop }); toast("Chat theme set"); openInfo(id); };
  $("wps2").onclick = () => { setPref("wp", sel.wp); setPref("nop", sel.nop ? "1" : "0"); Object.keys(contacts()).forEach((k) => saveContact(k, { wp: undefined, nop: undefined })); toast("Chat theme set for all chats"); openInfo(id); };
}];
PG.media = [["Media", "Media"], (b) => { const l = chat(cur).filter((m) => m.mt === "img" && !m.d); b.innerHTML = l.length ? `<div class="mgrid">${l.map((m) => `<div class="pic sq" data-mid="${esc(m.mid)}"></div>`).join("")}</div>` : '<p class="empty">No media</p>'; hydrate(b); b.onclick = (e) => { const p = e.target.closest(".pic"); if (p) openViewer(p.dataset.mid); }; }];

function bump(f) { if (cur !== f || curView !== "chat" || document.hidden) { const c = contacts()[f]; saveContact(f, { ur: (c.ur || 0) + 1, uf: c.uf || Date.now() }); banner(f); } }

// In-app banner for a message in a chat that is not on screen
let bnTimer, bnY = null;
const hideBanner = () => { clearTimeout(bnTimer); $("bn").hidden = true; };
function banner(id, text) {
  const c = contacts()[id], m = chat(id).at(-1);
  if (!c || !m || c.mute || document.hidden || !$("lock").hidden || (!text && !showOn(id))) return;
  const b = $("bn");
  b.innerHTML = `${c.lock ? "" : avatar(c, c.name)}<div class="rt"><b></b><small></small></div>`;
  b.querySelector("b").textContent = c.lock ? "BlinQ" : c.name;
  b.querySelector("small").textContent = c.lock ? "New message" : text || (c.g && m.u ? memName(c, m.u) + ": " : "") + String(m.x).slice(0, 120);
  b.dataset.id = id; b.hidden = false;
  clearTimeout(bnTimer); bnTimer = setTimeout(hideBanner, 4000);
}
$("bn").addEventListener("pointerdown", (e) => (bnY = e.clientY));
$("bn").addEventListener("pointermove", (e) => { if (bnY !== null && e.clientY - bnY < -20) { bnY = null; hideBanner(); } });
$("bn").addEventListener("click", () => {
  const id = $("bn").dataset.id; hideBanner();
  if (rec || !contacts()[id]) return;
  for (const x of ["mm", "emp", "att", "fw", "pv", "vw", "sheet"]) $(x).hidden = true;
  stopCam(); openChat(id);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden && curView === "chat" && cur) saveContact(cur, { ur: 0, uf: 0 }); });
let lf = "all";
$("chips").onclick = (e) => { const b = e.target.closest("button"); if (b) { lf = b.dataset.f; renderList(); } };
$("inp").oninput = () => { syncBar(); if (cur) saveContact(cur, { dr: $("inp").value }); };
$("msgs").addEventListener("scroll", () => { const m = $("msgs"), gap = m.scrollHeight - m.scrollTop - m.clientHeight; if (gap < 120) { dnN = 0; setDn(); } $("dn").hidden = gap < 320 && !dnN; });
$("dn").innerHTML = ic("down"); $("dn").onclick = () => ($("msgs").scrollTop = 1e9);
$("sbs").innerHTML = ic("star"); $("sbf").innerHTML = ic("fwd"); $("sbd").innerHTML = ic("trash");

function muteMenu(id, c) {
  const done = () => (curView === "info" ? openInfo(id) : curView === "chat" ? openChat(id) : renderList());
  if (c.mute) { saveContact(id, { mute: false }); return done(); }
  sheet([["8 hours", () => { saveContact(id, { mute: Date.now() + 288e5 }); done(); }], ["1 week", () => { saveContact(id, { mute: Date.now() + 6048e5 }); done(); }], ["Always", () => { saveContact(id, { mute: 1 }); done(); }]]);
}
const toggleStar = (m) => { patchMsg(cur, m.i, (x) => (x.st = !x.st)); renderMsgs(); };
function startSelect(m) { selMode = true; selSet.clear(); selSet.add(m.i); selUI(); }
function toggleSel(i) { selSet.has(i) ? selSet.delete(i) : selSet.add(i); if (!selSet.size) return endSelect(); selUI(); }
function endSelect() { selMode = false; selSet.clear(); selUI(); }
function selUI() { document.querySelector("#chat footer").hidden = selMode; $("sb").hidden = !selMode; $("sbn").textContent = selSet.size + " selected"; renderMsgs(); }
const selMsgs = () => chat(cur).filter((m) => selSet.has(m.i));
const delLocal = (m) => { if (m.mid) mdel("m:" + m.mid); saveChat(cur, chat(cur).filter((x) => x.i !== m.i)); };
const delAll = (id, m) => tx(id, { k: "del", i: m.i }).then(() => patchMsg(id, m.i, (x) => { if (x.mid) mdel("m:" + x.mid); Object.assign(x, { x: "You deleted this message", d: 1, re: {} }); })).catch((er) => toast(er.message));
$("sbx").onclick = endSelect;
$("sbs").onclick = () => { const ms = selMsgs(), all = ms.every((m) => m.st); ms.forEach((m) => patchMsg(cur, m.i, (x) => (x.st = !all))); endSelect(); };
$("sbf").onclick = () => { const ms = selMsgs().filter((m) => !m.d); if (ms.length) { fwPick(ms); endSelect(); } };
$("sbd").onclick = () => { const ms = selMsgs(), id = cur; sheet([["Delete for me", () => { ms.forEach(delLocal); endSelect(); }], ...(ms.every((m) => m.o && !m.d) ? [["Delete for everyone", async () => { for (const m of ms) await delAll(id, m); endSelect(); }]] : [])]); };

let vwMid = "";
function openViewer(mid) { mget("m:" + mid).then((u) => { if (!u) return; vwMid = mid; $("vw").innerHTML = `<img src="${u}"><button class="pvx">✕</button><button class="vsv">Save / Share</button>`; $("vw").hidden = false; }); }
$("vw").onclick = (e) => { if (e.target.closest(".vsv")) return shareBlob(vwMid, "blinq-photo.jpg"); $("vw").hidden = true; };
async function shareBlob(mid, fn) {
  try { const u = await mget("m:" + mid); if (!u) return toast("File not found"); const safe = fn.replace(/[^\w.\- ]/g, "_") || "file"; const r = await Filesystem.writeFile({ path: safe, data: u.split(",")[1], directory: Directory.Cache }); await Share.share({ title: safe, url: r.uri }); }
  catch (e) { if (!/cancel/i.test(String(e.message))) toast("Couldn't open: " + e.message); }
}
async function sendDoc(id, srcMid, fn, fs, mime, extra = {}) {
  const url = await mget("m:" + srcMid), mid = uid() + uid(); await mput("m:" + mid, url);
  await queueMedia(id, { i: uid(), o: 1, x: "📄 " + fn, t: Date.now(), mt: "doc", mid, fn, fs, mime, ...extra, ...dsx(id) }, { dt: "doc", fn, mime, nm: nmx(), ...(extra.fw && { fw: 1 }) });
}
$("pdoc").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f || !cur) return;
  if (f.size > 700 * 1024) return toast("Files up to 700 KB for now");
  const mime = f.type || "application/octet-stream", tmp = uid(), id = cur;
  try {
    const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(f); });
    await mput("m:" + tmp, url.replace(/^data:[^;,]*/, "data:" + mime)); toast("Sending file…");
    await sendDoc(id, tmp, f.name.slice(0, 80), f.size, mime); await mdel("m:" + tmp); if (cur === id) renderMsgs(); playSent();
  } catch (er) { toast("Couldn't send: " + er.message); }
};
async function sendCard(id, card, extra = {}) {
  await tx(id, { k: "cc", cid: card.id, ik: card.ik, nm: card.nm, ...(extra.fw && { fw: 1 }) });
  addMsg(id, { i: uid(), o: 1, x: "👤 " + card.nm, t: Date.now(), mt: "card", card, ...extra, ...(contacts()[id]?.dis && { exp: Date.now() + contacts()[id].dis * 1000 }) });
}
function gotCard(f, p, gid) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(p.cid || "") || typeof p.ik !== "string" || p.ik.length > 64 || typeof p.nm !== "string") return;
  if (!gid && !contacts()[f]) saveContact(f, { name: "BlinQ " + f.slice(0, 5), state: "pending" });
  const c = contacts()[gid || f], nm = p.nm.slice(0, 30);
  addMsg(gid || f, { i: uid(), o: 0, ...(gid && { u: f }), x: "👤 " + nm, t: Date.now(), mt: "card", card: { id: p.cid, ik: p.ik, nm }, ...(p.fw && { fw: 1 }), ...(c.dis && { exp: Date.now() + c.dis * 1000 }) });
  if (!c.mute) playRecv(gid || f); bump(gid || f);
}
function ccPick() {
  const list = Object.entries(contacts()).filter(([id, c]) => c.state === "ok" && id !== cur && peerIk(id)); if (!list.length) return toast("No contact to share yet");
  const p = $("fw");
  p.innerHTML = `<header><button id="fwx">✕</button><b>Share contact</b></header>${list.map(([id, c]) => `<div class="row" data-id="${esc(id)}">${avatar(c, c.name)}<div class="rt"><b>${esc(c.name)}</b></div></div>`).join("")}`; p.hidden = false;
  p.onclick = async (e) => {
    if (e.target.closest("#fwx")) { p.hidden = true; return; }
    const r = e.target.closest(".row"); if (!r) return; p.hidden = true; const id = r.dataset.id;
    try { await sendCard(cur, { id, ik: peerIk(id), nm: contacts()[id].name }); renderMsgs(); } catch (er) { toast("Couldn't send: " + er.message); }
  };
}
const cardAction = (cid, ik, nm) => (contacts()[cid] ? openChat(cid) : addFromText(JSON.stringify({ v: 1, id: cid, ik, n: nm })));
function jump(i) { const el = $("msgs").querySelector(`.b[data-i="${CSS.escape(i)}"]`); if (el) { el.scrollIntoView({ block: "center" }); el.classList.add("hl"); setTimeout(() => el.classList.remove("hl"), 1300); } }
let lastTap = { i: null, t: 0 };
$("msgs").addEventListener("click", (e) => {
  if (Date.now() < noClick) return;
  const b = e.target.closest(".b");
  if (selMode) { if (b?.dataset.i) toggleSel(b.dataset.i); return; }
  const q = e.target.closest(".q[data-j]"); if (q) return jump(q.dataset.j);
  if (b?.dataset.i && !e.target.closest(".lk,.vp,.vr,.pic,.doc,.addc")) { // double tap = ❤️
    const now = Date.now();
    if (lastTap.i === b.dataset.i && now - lastTap.t < 320) { lastTap = { i: null, t: 0 }; const mm = chat(cur).find((x) => x.i === b.dataset.i); if (mm && !mm.d && !mm.s) react(mm, "❤️"); return; }
    lastTap = { i: b.dataset.i, t: now };
  }
  const a = e.target.closest(".lk"); if (a) { if (/^https?:\/\//i.test(a.dataset.u)) Browser.open({ url: a.dataset.u }); return; }
  const vpb = e.target.closest(".vp"); if (vpb) return toggleVoice(vpb.closest(".vc")); if (e.target.closest(".vr")) return cycleRate();
  const p = e.target.closest(".pic"); if (p) return openViewer(p.dataset.mid);
  const d = e.target.closest(".doc"); if (d) return shareBlob(d.dataset.mid, d.dataset.fn);
  const c = e.target.closest(".addc"); if (c) cardAction(c.dataset.cid, c.dataset.ik, c.dataset.nm);
});

// ---- v0.11.0: voice messages (16 kHz IMA ADPCM, plays everywhere via WebAudio) ----
const STEP = [7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,494,544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,9493,10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,27086,29794,32767];
const IDX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
function adpcmEnc(pcm) {
  let pred = 0, idx = 0, o = 3, hi = false, byte = 0; const out = new Uint8Array(Math.ceil(pcm.length / 2) + 4);
  out[0] = 0; out[1] = 0; out[2] = 0;
  for (let i = 0; i < pcm.length; i++) {
    let step = STEP[idx], diff = pcm[i] - pred, code = 0;
    if (diff < 0) { code = 8; diff = -diff; }
    let vpd = step >> 3;
    if (diff >= step) { code |= 4; diff -= step; vpd += step; }
    step >>= 1; if (diff >= step) { code |= 2; diff -= step; vpd += step; }
    step >>= 1; if (diff >= step) { code |= 1; vpd += step; }
    pred += code & 8 ? -vpd : vpd; pred = Math.max(-32768, Math.min(32767, pred)); idx = Math.max(0, Math.min(88, idx + IDX[code]));
    if (!hi) { byte = code; hi = true; } else { out[o++] = byte | (code << 4); hi = false; }
  }
  if (hi) out[o++] = byte;
  return out.subarray(0, o);
}
function adpcmDec(buf, n) {
  let pred = ((buf[0] | (buf[1] << 8)) << 16) >> 16, idx = Math.min(88, buf[2]), o = 0; const out = new Float32Array(n);
  for (let i = 3; i < buf.length && o < n; i++) for (let k = 0; k < 2 && o < n; k++) {
    const code = k ? buf[i] >> 4 : buf[i] & 15, step = STEP[idx]; let vpd = step >> 3;
    if (code & 4) vpd += step; if (code & 2) vpd += step >> 1; if (code & 1) vpd += step >> 2;
    pred += code & 8 ? -vpd : vpd; pred = Math.max(-32768, Math.min(32767, pred)); idx = Math.max(0, Math.min(88, idx + IDX[code])); out[o++] = pred / 32768;
  }
  return out;
}
function resample16k(x, rate) {
  const ratio = rate / 16000, n = Math.floor(x.length / ratio), out = new Int16Array(n);
  for (let i = 0; i < n; i++) { const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio)); let s = 0; for (let k = a; k < b && k < x.length; k++) s += x[k]; out[i] = Math.max(-32768, Math.min(32767, (s / (b - a)) * 32767)); }
  return out;
}
function waveform(pcm) {
  const out = []; let mx = 1;
  for (let b = 0; b < 32; b++) { const a = Math.floor((b * pcm.length) / 32), z = Math.floor(((b + 1) * pcm.length) / 32); let s = 0; for (let i = a; i < z; i += 4) s += Math.abs(pcm[i]); const v = s / Math.max(1, (z - a) / 4); out.push(v); mx = Math.max(mx, v); }
  return out.map((v) => Math.round((v / mx) * 20));
}
const mmss = (s) => Math.floor(s / 60) + ":" + String(Math.round(s % 60)).padStart(2, "0");
const voiceBody = (m) => `<div class="vc" data-mid="${esc(m.mid)}" data-dur="${m.dur || 0}" data-ns="${m.ns || 0}"><button class="vp">${ic("play", 22)}</button><div class="wfm">${(m.wf && m.wf.length ? m.wf : Array(32).fill(6)).map((h) => `<i style="height:${3 + h * 1.4}px"></i>`).join("")}</div><button class="vr">1×</button><small class="vt">${mmss(m.dur || 0)}</small></div>`;

let rec = null, rg = null, rtimer = null, rint = null, vrate = 1, vp = null;
const recDur = () => (rec ? (rec.chunks.length * 4096) / rec.ctx.sampleRate : 0);
function recUI(on) {
  clearInterval(rint); $("rcb").hidden = !on; if (!on || !rec) return;
  $("rcb").classList.toggle("lkd", rec.locked); $("rch").hidden = rec.locked; $("rcl").hidden = !rec.locked; $("rcp").innerHTML = ic(rec.paused ? "mic" : "pause", 22);
  rint = setInterval(() => ($("rct").textContent = mmss(recDur())), 150);
}
async function recStart(g) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (rg !== g) { stream.getTracks().forEach((t) => t.stop()); return; }
    const ctx = new (window.AudioContext || window.webkitAudioContext)(); await ctx.resume?.();
    const src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(4096, 1, 1), mute = ctx.createGain(); mute.gain.value = 0;
    const r = { stream, ctx, src, proc, chunks: [], paused: false, locked: false };
    proc.onaudioprocess = (ev) => { if (r.paused || rec !== r) return; r.chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0))); if ((r.chunks.length * 4096) / ctx.sampleRate > 75) recFinish(true); };
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    rec = r; navigator.vibrate?.(20); recUI(true);
  } catch (er) { toast("Microphone unavailable (" + (er.name || er.message) + ")"); }
}
function recStop() { if (!rec) return null; const r = rec; rec = null; try { r.proc.disconnect(); r.src.disconnect(); r.stream.getTracks().forEach((t) => t.stop()); r.ctx.close(); } catch {} recUI(false); return r; }
async function sendVoice(id, b64, ns, dur, wf, extra = {}) {
  const mid = uid() + uid(); await mput("m:" + mid, "data:audio/x-adpcm;base64," + b64);
  await queueMedia(id, { i: uid(), o: 1, x: "🎤 Voice message", t: Date.now(), mt: "voice", mid, dur, ns, wf, ...extra, ...dsx(id) }, { dt: "voice", dur, ns, wf, nm: nmx(), ...(extra.fw && { fw: 1 }) });
}
async function recFinish(send) {
  const r = recStop(); if (!r || !send) return;
  const total = r.chunks.reduce((n, c) => n + c.length, 0), dur = total / r.ctx.sampleRate;
  if (dur < 0.7) return toast("Too short. Hold the mic and speak.");
  const f = new Float32Array(total); let o = 0; for (const c of r.chunks) { f.set(c, o); o += c.length; }
  let pk = 0; for (let i = 0; i < f.length; i += 16) pk = Math.max(pk, Math.abs(f[i]));
  const gain = pk > 0.01 ? Math.min(3, 0.85 / pk) : 1; if (gain > 1.05) for (let i = 0; i < f.length; i++) f[i] *= gain;
  const pcm = resample16k(f, r.ctx.sampleRate), bytes = adpcmEnc(pcm), wf = waveform(pcm), id = cur;
  let bin = ""; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  toast("Sending voice message…");
  try { await sendVoice(id, btoa(bin), pcm.length, Math.round(dur), wf); if (cur === id) { fresh = false; renderMsgs(); $("msgs").scrollTop = 1e9; } playSent(); } catch (er) { toast("Couldn't send: " + er.message); }
}
$("rcd").innerHTML = ic("trash", 22); $("rcs").innerHTML = ic("send", 22);
$("rcd").onclick = () => recFinish(false); $("rcs").onclick = () => recFinish(true);
$("rcp").onclick = () => { if (rec) { rec.paused = !rec.paused; recUI(true); } };
$("snd").oncontextmenu = (e) => e.preventDefault();
$("snd").addEventListener("pointerdown", (e) => {
  if ($("inp").value.trim()) return;
  const g = { x: e.clientX, y: e.clientY, started: false }; rg = g;
  rtimer = setTimeout(() => { g.started = true; recStart(g); }, 220);
});
$("snd").addEventListener("pointermove", (e) => {
  if (!rg?.started || !rec || rec.locked) return;
  const dx = e.clientX - rg.x, dy = e.clientY - rg.y;
  if (dx < -90) { recFinish(false); rg = null; } else if (dy < -70) { rec.locked = true; recUI(true); }
});
const rEnd = () => { clearTimeout(rtimer); if (!rg) return; const g = rg; rg = null; if (!g.started) return toast("Hold the mic to record, release to send"); if (!rec) return toast("Hold a little longer to record"); if (!rec.locked) recFinish(true); };
$("snd").addEventListener("pointerup", rEnd);
$("snd").addEventListener("pointercancel", () => { clearTimeout(rtimer); if (rg?.started && rec && !rec.locked) recFinish(false); rg = null; });
document.addEventListener("visibilitychange", () => { if (document.hidden && rec) recFinish(false); });

async function loadVoice(mid, ns) {
  const u = await mget("m:" + mid); if (!u) return null;
  const bytes = Uint8Array.from(atob(u.split(",")[1]), (c) => c.charCodeAt(0)), n = Math.min(ns || (bytes.length - 3) * 2, (bytes.length - 3) * 2), f = adpcmDec(bytes, n), b = audio().createBuffer(1, f.length, 16000);
  b.copyToChannel(f, 0); return b;
}
async function toggleVoice(vc) {
  const mid = vc.dataset.mid; await audio().resume?.();
  if (vp && vp.mid === mid) { if (vp.playing) pauseVoice(); else playFrom(vp.off); return; }
  stopVoice(); const buf = await loadVoice(mid, +vc.dataset.ns); if (!buf) return toast("Voice message not found");
  vp = { mid, buf, off: 0, playing: false }; playFrom(0);
}
function playFrom(off) {
  const c = audio(), s = c.createBufferSource(); s.buffer = vp.buf; s.playbackRate.value = vrate; s.connect(c.destination);
  vp.src = s; vp.t0 = c.currentTime; vp.off = off; vp.rate = vrate; vp.playing = true; s.start(0, off);
  s.onended = () => { if (vp && vp.src === s && vp.playing) { vp.off = 0; vp.playing = false; paintV(); } };
  tickV();
}
function pauseVoice() { vp.off += (audio().currentTime - vp.t0) * vp.rate; vp.playing = false; try { vp.src.onended = null; vp.src.stop(); } catch {} paintV(); }
function stopVoice() { if (vp) { try { vp.src.onended = null; vp.src.stop(); } catch {} vp = null; paintV(); } }
function cycleRate() { vrate = vrate === 1 ? 1.5 : vrate === 1.5 ? 2 : 1; if (vp?.playing) { pauseVoice(); playFrom(vp.off); } paintV(); }
function paintV() {
  document.querySelectorAll(".vc").forEach((el) => {
    const on = vp && vp.mid === el.dataset.mid, dur = +el.dataset.dur || 0;
    const pos = on ? (vp.playing ? vp.off + (audio().currentTime - vp.t0) * vp.rate : vp.off) : 0, frac = on && vp.buf.duration ? Math.min(1, pos / vp.buf.duration) : 0;
    el.querySelector(".vp").innerHTML = ic(on && vp.playing ? "pause" : "play", 22);
    el.querySelectorAll(".wfm i").forEach((b, i, all) => b.classList.toggle("on", i < frac * all.length));
    el.querySelector(".vt").textContent = mmss(on && pos > 0 ? pos : dur); el.querySelector(".vr").textContent = vrate + "×";
  });
}
function tickV() { paintV(); if (vp?.playing) requestAnimationFrame(tickV); }

// ---- v0.12.0: groups and broadcast lists (client-side fan-out, no server state) ----
const okPhoto = (s, n) => typeof s === "string" && s.length <= n && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s);
function pickPhoto(px, cb) {
  const i = document.createElement("input"); i.type = "file"; i.accept = "image/*";
  i.onchange = async () => {
    const f = i.files[0]; if (!f) return;
    try {
      const bmp = await createImageBitmap(f), s = Math.min(bmp.width, bmp.height), c = document.createElement("canvas"); c.width = c.height = px;
      const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, px, px);
      let q = 0.85, d = c.toDataURL("image/jpeg", q); while (d.length > 22000 && q > 0.4) d = c.toDataURL("image/jpeg", (q -= 0.08)); cb(d);
    } catch { toast("Couldn't read that photo"); }
  };
  i.click();
}
const MAXG = 10, isG = (id) => /^g[0-9a-f]{16}$/.test(id), isB = (id) => /^b[0-9a-f]{16}$/.test(id);
const hue = (s) => `hsl(${[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7)} 65% 68%)`;
const nameOf = (id) => contacts()[id]?.name || "Someone";
const memName = (c, id) => (id === me.id ? "You" : contacts()[id]?.name || c.mem?.find((x) => x.id === id)?.n || "BlinQ " + id.slice(0, 5));
const sys = (x) => ({ i: uid(), o: 0, s: 1, x, t: Date.now() });
const groupSub = (c) => (c.left ? "You left this group" : c.mem.map((x) => memName(c, x.id)).join(", "));
const cleanMem = (a) => a.filter((x) => x && /^[A-Za-z0-9_-]{43}$/.test(x.id || "")).slice(0, MAXG + 2).map((x) => ({ id: x.id, ik: String(x.ik || "").slice(0, 64), n: String(x.n || "").slice(0, 30) }));
async function ensureSession(id, ik) {
  if (peerIk(id)) return;
  const r = await fetch(`${RELAY}/prekeys/${id}`); if (!r.ok) throw new Error("member has not been online yet");
  const bundle = JSON.parse(await r.text()); if (!ik || bundle.ik !== ik) throw new Error("key mismatch");
  await run(() => startSession(id, bundle));
}
async function gtx(gid, obj) {
  const c = contacts()[gid]; if (!c) throw new Error("Group not found");
  if (c.ch && c.own !== me.id) throw new Error("Only the owner can post in this channel");
  const targets = c.mem.filter((x) => x.id !== me.id && x.st !== "no"), body = c.g ? { ...obj, g: gid } : c.ch ? { ...obj, cn: gid } : obj; let ok = 0, bad = 0;
  for (const x of targets) { try { if (c.g) await ensureSession(x.id, x.ik); await tx1(x.id, body); ok++; } catch { bad++; } }
  if (!ok && targets.length) throw new Error("Couldn't reach anyone");
  if (bad) toast(`Not delivered to ${bad} of ${targets.length}`);
}
const tx = (id, obj) => (isG(id) || isB(id) ? gtx(id, obj) : tx1(id, obj));
async function pushState(gid, extra = []) {
  const c = contacts()[gid], st = { k: "gu", g: gid, nm: c.name, mem: c.mem, adm: c.adm, ver: c.ver, p: c.photo || "" };
  for (const id of [...c.mem.map((x) => x.id), ...extra]) { if (id === me.id) continue; try { await ensureSession(id, c.mem.find((x) => x.id === id)?.ik); await tx1(id, st); } catch {} }
}
function gotGu(f, p, c) {
  const gid = p.g; if (!isG(gid) || !Array.isArray(p.mem)) return;
  const mem = cleanMem(p.mem), adm = (Array.isArray(p.adm) ? p.adm : []).filter((x) => mem.some((y) => y.id === x)).slice(0, 3), nm = String(p.nm || "Group").slice(0, 40), ver = p.ver | 0, g = contacts()[gid];
  if (!g) {
    if (c?.state !== "ok" || !mem.some((x) => x.id === me.id) || !adm.includes(f)) return;
    saveContact(gid, { name: nm, state: "ok", g: 1, mem, adm, ver, ...(okPhoto(p.p, 24000) && { photo: p.p }) }); addMsg(gid, sys(`${nameOf(f)} added you to “${nm}”`)); playRecv(gid); bump(gid); return;
  }
  if (!g.adm.includes(f) || ver <= (g.ver || 0)) return;
  if (!mem.some((x) => x.id === me.id)) { saveContact(gid, { left: 1, ver }); addMsg(gid, sys("You were removed from this group")); return; }
  const added = mem.filter((x) => !g.mem.some((y) => y.id === x.id)), gone = g.mem.filter((x) => !mem.some((y) => y.id === x.id));
  saveContact(gid, { name: nm, mem, adm, ver, ...(okPhoto(p.p, 24000) ? { photo: p.p } : p.p === "" ? { photo: "" } : {}) });
  if (p.p && p.p !== g.photo) addMsg(gid, sys(`${nameOf(f)} changed the group photo`));
  if (nm !== g.name) addMsg(gid, sys(`${nameOf(f)} renamed the group to “${nm}”`));
  added.forEach((x) => addMsg(gid, sys(`${x.id === me.id ? "You were" : (x.n || "Someone") + " was"} added`)));
  gone.forEach((x) => addMsg(gid, sys(`${memName(g, x.id)} was removed`)));
}
async function gotGroup(f, p, k, c) {
  if (k === "gu") gotGu(f, p, c);
  else {
    const gid = p.g, g = contacts()[gid]; if (!g || !g.g || g.left || !g.mem.some((x) => x.id === f)) return;
    const pk = peerIk(f), mi = g.mem.find((x) => x.id === f)?.ik; if (pk && mi && pk !== mi) return;
    if (k === "gl") { saveContact(gid, { mem: g.mem.filter((x) => x.id !== f) }); addMsg(gid, sys(`${memName(g, f)} left`)); }
    else if (k === "m") { addMsg(gid, { i: isMsgId(p.i) ? p.i : uid(), o: 0, u: f, x: String(p.x), t: Date.now(), ...(g.dis && { exp: Date.now() + g.dis * 1000 }), ...quoted(p.r), ...(p.fw && { fw: 1 }) }); if (!g.mute) playRecv(gid); bump(gid); }
    else if (k === "re") { patchMsg(gid, p.i, (x) => (x.re = { ...x.re, [f]: String(p.e).slice(0, 8) })); reactNote(gid, f, p.i, p.e); }
    else if (k === "del") patchMsg(gid, p.i, (x) => { if (x.u === f) { if (x.mid) mdel("m:" + x.mid); Object.assign(x, { x: GONE, d: 1, re: {} }); } });
    else if (k === "ed") gotEdit(gid, f, p);
    else if (k === "pn") gotPin(gid, f, p);
    else if (k === "dis") { if (g.adm.includes(f) && [0, 3600, 86400, 604800].includes(p.s)) setDis(gid, p.s, false); }
    else if (k === "mc") await gotChunk(f, p, gid);
    else if (k === "cc") gotCard(f, p, gid);
  }
  const t = p.g; cur === t ? renderMsgs() : $("list").hidden || renderList(); if (!$("grp").hidden) renderGroupsTab("g");
}
function renderGroupsTab(kind = "g") {
  const id = kind === "g" ? "grp" : "bro", name = kind === "g" ? "Groups" : "Broadcasts";
  const items = Object.entries(contacts()).filter(([, c]) => (kind === "g" ? c.g : c.b) && (!c.lock || showLocked)).sort((a, b) => (chat(b[0]).at(-1)?.t || 0) - (chat(a[0]).at(-1)?.t || 0));
  $(id).innerHTML = `<div class="top"><span></span><button class="cb pr" id="${id}-new">${ic("plus")}</button></div><h1>${name}</h1><div class="grows" id="${id}-rows"></div>`;
  $(`${id}-rows`).innerHTML = items.length ? items.map(([gid, c]) => { const m = chat(gid).at(-1); return `<div class="row" data-id="${esc(gid)}">${avatar(c, c.name)}<div class="rt"><div class="rn"><b>${kindIcon(c)}${esc(c.name)}</b><small>${m ? fmt(m.t) : ""}</small></div><small>${c.v ? "" : ""}${esc(m ? m.x : kind === "g" ? c.mem.length + " members" : c.mem.length + " recipients")}</small></div></div>`; }).join("") : `<p class="empty">No ${kind === "g" ? "groups" : "broadcast lists"} yet. Tap + to create one.</p>`;
  document.querySelectorAll(`#${id}-rows .row`).forEach((r) => (r.onclick = () => openChat(r.dataset.id)));
  $(`${id}-new`).onclick = () => newGroupPanel(kind);
}
function newGroupPanel(kind, gid) {
  const have = gid ? contacts()[gid].mem.map((x) => x.id) : [];
  const list = Object.entries(contacts()).filter(([id, c]) => !c.g && !c.b && c.state === "ok" && peerIk(id) && !have.includes(id));
  if (!list.length) return toast(gid ? "No more contacts to add" : "Add some contacts first");
  const sel = new Set(), p = $("fw"), room = MAXG - (gid ? have.length : 1);
  p.innerHTML = `<header><button id="fwx">✕</button><b>${gid ? "Add " + (kind === "g" ? "members" : "recipients") : kind === "g" ? "New group" : "New broadcast channel"}</b><button id="fwgo" disabled>${gid ? "Add" : "Create"}</button></header>${gid ? "" : `<div style="padding:8px 16px"><input id="gnm" style="width:100%" maxlength="40" placeholder="${kind === "g" ? "Group name" : "Channel name (optional)"}"></div>`}<small style="padding:0 16px">Select up to ${room} contacts</small><div id="gl"></div>`;
  const draw = () => { $("gl").innerHTML = list.map(([id, c]) => `<div class="row${sel.has(id) ? " on" : ""}" data-id="${esc(id)}">${avatar(c, c.name)}<div class="rt"><b>${esc(c.name)}</b></div>${sel.has(id) ? ic("check", 20) : ""}</div>`).join(""); $("fwgo").disabled = !sel.size; };
  draw(); p.hidden = false;
  p.onclick = (e) => {
    if (e.target.closest("#fwx")) { p.hidden = true; return; }
    if (e.target.closest("#fwgo")) { const nm = gid ? "" : $("gnm").value.trim(); if (!gid && kind === "g" && !nm) return toast("Enter a group name"); p.hidden = true; gid ? addMembersTo(gid, [...sel]) : createGroup(kind, nm, [...sel]); return; }
    const r = e.target.closest("#gl .row"); if (!r) return; const id = r.dataset.id;
    sel.has(id) ? sel.delete(id) : sel.size < room ? sel.add(id) : toast(`Up to ${MAXG} members for now`); draw();
  };
}
async function createGroup(kind, name, ids) {
  const gid = kind + uid() + uid();
  if (kind === "g") {
    const mem = [{ id: me.id, ik: myIk(), n: myName() || "Me" }, ...ids.map((id) => ({ id, ik: peerIk(id), n: contacts()[id].name }))];
    saveContact(gid, { name, state: "ok", g: 1, mem, adm: [me.id], ver: 1 }); addMsg(gid, sys(`You created group “${name}”`)); openChat(gid);
    pushState(gid);
  } else { saveContact(gid, { name: name || "Broadcast channel", state: "ok", b: 1, ch: 1, own: me.id, mem: ids.map((id) => ({ id, n: contacts()[id].name, st: "inv" })), ver: 1 }); addMsg(gid, sys("Channel created. People can read it after they accept.")); openChat(gid); pushChannel(gid); }
}
// Broadcast channel: the owner posts, members accept an invitation and can only read.
async function pushChannel(id, only) {
  const c = contacts()[id], st = { k: "bu", cn: id, nm: c.name, ver: c.ver, p: c.photo || "" };
  for (const x of c.mem.filter((y) => (only ? only.includes(y.id) : y.st !== "no"))) { try { await tx1(x.id, st); } catch {} }
}
const isRecipient = (c) => !!(c?.ch && c.own !== me.id);
function acceptChannel(id) {
  const c = contacts()[id]; saveContact(id, { st: "ok" }); addMsg(id, sys("You joined this channel"));
  tx1(c.own, { k: "br", cn: id, y: 1 }).catch((e) => toast("Couldn't tell the owner: " + e.message)); openChat(id);
}
function declineChannel(id) { const c = contacts()[id]; tx1(c.own, { k: "br", cn: id, y: 0 }).catch(() => {}); deleteGroup(id); }
async function gotChannel(f, p, k, c) {
  const id = p.cn, ch = contacts()[id];
  if (id !== undefined && !isB(id)) return;
  if (k === "bu") {
    if (!isB(id)) return;
    if (!ch) { if (c?.state !== "ok" || p.rm) return; saveContact(id, { name: String(p.nm || "Channel").slice(0, 40), state: "ok", b: 1, ch: 1, own: f, st: "inv", ver: p.ver | 0, mem: [], ...(okPhoto(p.p, 24000) && { photo: p.p }) }); addMsg(id, sys(`${nameOf(f)} invited you to this channel`)); playRecv(id); bump(id); }
    else if (ch.own === f && p.rm) { saveContact(id, { left: 1 }); addMsg(id, sys("You were removed from this channel")); }
    else if (ch.own === f && (p.ver | 0) > (ch.ver || 0)) saveContact(id, { name: String(p.nm || ch.name).slice(0, 40), ver: p.ver | 0, ...(okPhoto(p.p, 24000) ? { photo: p.p } : p.p === "" ? { photo: "" } : {}) });
  } else if (k === "br") {
    if (ch?.own !== me.id || !ch.mem.some((x) => x.id === f)) return;
    saveContact(id, { mem: ch.mem.map((x) => (x.id === f ? { ...x, st: p.y ? "ok" : "no" } : x)) }); addMsg(id, sys(`${nameOf(f)} ${p.y ? "joined" : "declined"}`));
  } else if (ch && ch.own === f && ch.st === "ok" && !ch.left) {
    if (k === "m") { addMsg(id, { i: isMsgId(p.i) ? p.i : uid(), o: 0, u: f, x: String(p.x), t: Date.now(), ...quoted(p.r), ...(p.fw && { fw: 1 }) }); if (!ch.mute) playRecv(id); bump(id); }
    else if (k === "del") patchMsg(id, p.i, (x) => { if (x.u === f) { if (x.mid) mdel("m:" + x.mid); Object.assign(x, { x: GONE, d: 1, re: {} }); } });
    else if (k === "ed") gotEdit(id, f, p);
    else if (k === "pn") gotPin(id, f, p);
    else if (k === "mc") await gotChunk(f, p, id);
    else if (k === "cc") gotCard(f, p, id);
  }
  cur === id ? openChat(id) : $("list").hidden || renderList(); if (!$("bro").hidden) renderGroupsTab("b");
}
async function addMembersTo(gid, ids) {
  const c = contacts()[gid], add = ids.map((id) => ({ id, ik: peerIk(id), n: contacts()[id].name, ...(c.ch && { st: "inv" }) }));
  if (c.mem.length + add.length > MAXG) return toast(`Up to ${MAXG} members for now`);
  saveContact(gid, { mem: [...c.mem, ...add], ver: (c.ver || 0) + 1 }); if (c.g) { addMsg(gid, sys(`You added ${add.map((x) => x.n).join(", ")}`)); pushState(gid); } else if (c.ch) pushChannel(gid, ids);
  openGroupInfo(gid);
}
function removeMember(gid, id) {
  const c = contacts()[gid], who = memName(c, id);
  saveContact(gid, { mem: c.mem.filter((x) => x.id !== id), ver: (c.ver || 0) + 1 }); if (c.ch) tx1(id, { k: "bu", cn: gid, rm: 1 }).catch(() => {}); if (c.g) { addMsg(gid, sys(`You removed ${who}`)); pushState(gid, [id]); }
  openGroupInfo(gid);
}
async function leaveGroup(gid) {
  const c = contacts()[gid]; saveContact(gid, { left: 1 }); addMsg(gid, sys("You left")); 
  for (const x of c.mem) { if (x.id === me.id) continue; try { await ensureSession(x.id, x.ik); await tx1(x.id, { k: "gl", g: gid }); } catch {} }
  openGroupInfo(gid);
}
function deleteGroup(gid) { const all = contacts(); delete all[gid]; localStorage.setItem("blinq.d.c", JSON.stringify(all)); localStorage.removeItem("blinq.d.m." + gid); cur = null; show("list"); }
function openGroupInfo(id) {
  const c = contacts()[id], b = $("infob"); cur = id; const adm = c.b ? !isRecipient(c) : c.adm?.includes(me.id) && !c.left, word = c.g ? "members" : "recipients";
  b.innerHTML = `<div class="prof">${avatar(c, c.name, 1)}<h2>${esc(c.name)}</h2><small>${c.g ? "Group" : c.ch ? "Broadcast channel" : "Broadcast list"} · ${isRecipient(c) ? "by " + esc(nameOf(c.own)) : c.mem.length + " " + word}</small></div><div class="tiles"><button id="i-s">${ic("search")}<span>Search</span></button><button id="i-m">${ic("bell")}<span>${c.mute ? "Unmute" : "Mute"}</span></button></div>`;
  card(b, [{ i: "image", l: "Media", v: String(chat(id).filter((m) => m.mt === "img" && !m.d).length), f: () => openPg("media") }, { i: "star", l: "Starred", v: String(chat(id).filter((m) => m.st).length), f: () => openPg("starred") }, { i: "palette", l: "Chat theme", f: () => wpMenu(id) }]);
  if (c.mem.length) card(b, c.mem.map((x) => ({ l: memName(c, x.id), v: c.ch ? { inv: "Invited", ok: "Joined", no: "Declined" }[x.st] || "" : c.adm?.includes(x.id) ? "Admin" : "", f: adm && x.id !== me.id ? () => sheet([["Remove", () => removeMember(id, x.id)]]) : undefined })));
  card(b, [...(adm ? [{ l: "Add " + word, f: () => newGroupPanel(c.g ? "g" : "b", id) }, { l: "Rename", f: () => { const n = prompt("New name", c.name); if (n?.trim()) { saveContact(id, { name: n.trim().slice(0, 40), ver: (c.ver || 0) + 1 }); if (c.g) pushState(id); else if (c.ch) pushChannel(id); openGroupInfo(id); } } }, { l: c.photo ? "Change photo" : "Add photo", f: () => pickPhoto(192, (d) => { saveContact(id, { photo: d, ver: (c.ver || 0) + 1 }); if (c.g) pushState(id); else if (c.ch) pushChannel(id); openGroupInfo(id); }) }, ...(c.photo ? [{ l: "Remove photo", f: () => { saveContact(id, { photo: "", ver: (c.ver || 0) + 1 }); if (c.g) pushState(id); else if (c.ch) pushChannel(id); openGroupInfo(id); } }] : [])] : []), { l: "Clear chat", f: () => confirm("Clear this chat?") && (chat(id).forEach((x) => x.mid && mdel("m:" + x.mid)), saveChat(id, []), openGroupInfo(id)) }]);
  card(b, [...(c.g && !c.left ? [{ l: "Leave group", f: () => confirm("Leave this group?") && leaveGroup(id) }] : []), ...(isRecipient(c) && !c.left ? [{ l: "Leave channel", f: () => confirm("Leave this channel?") && (c.st === "ok" && tx1(c.own, { k: "br", cn: id, y: 0 }).catch(() => {}), deleteGroup(id)) }] : []), ...(c.left || (c.b && !isRecipient(c)) ? [{ l: "Delete " + (c.g ? "group" : c.ch ? "channel" : "list"), f: () => confirm("Delete it from this phone?") && (c.ch && !isRecipient(c) && c.mem.forEach((x) => tx1(x.id, { k: "bu", cn: id, rm: 1 }).catch(() => {})), deleteGroup(id)) }] : [])]);
  $("i-s").onclick = () => { openChat(id); $("csq").hidden = false; $("csq").focus(); };
  $("i-m").onclick = () => muteMenu(id, c);
  show("info");
}

// ---- v0.13.0: push notifications (Android, Firebase) ----
let pushTok = "", pushErr = "", wsRef = null, pushInit = false;
let rekeying = false;
async function rekey() {
  if (rekeying) return; rekeying = true;
  try {
    for (const id of JSON.parse(pref("rekey", "[]"))) {
      try { await tx1(id, profilePayload()); setPref("rekey", JSON.stringify(JSON.parse(pref("rekey", "[]")).filter((x) => x !== id))); } catch {}
    }
  } finally { rekeying = false; }
}
const sendBg = () => { try { if (wsRef?.readyState === 1) wsRef.send(JSON.stringify({ t: "bg", v: document.hidden })); } catch {} };
document.addEventListener("visibilitychange", sendBg);
const sendTok = () => { try { if (wsRef?.readyState === 1) wsRef.send(JSON.stringify({ t: "push", tok: pref("push", "1") === "1" ? pushTok : "" })); } catch {} };
async function initPush() {
  if (Capacitor.getPlatform() !== "android" || pref("push", "1") !== "1") return;
  if (pushTok) return sendTok();
  try {
    if (!pushInit) {
      pushInit = true;
      PushNotifications.addListener("registration", (t) => { pushTok = t.value; pushErr = ""; sendTok(); });
      PushNotifications.addListener("registrationError", (e) => { pushErr = String(e.error || "registration failed"); });
      PushNotifications.addListener("pushNotificationReceived", () => {});
      await PushNotifications.createChannel({ id: "messages", name: "Messages", importance: 5, visibility: 0, vibration: true, sound: "blinq_msg.wav" });
    }
    let st = (await PushNotifications.checkPermissions()).receive;
    if (st.startsWith("prompt")) st = (await PushNotifications.requestPermissions()).receive;
    if (st !== "granted") { pushErr = "notification permission " + st; return; }
    await PushNotifications.register();
  } catch (e) { pushErr = String(e.message || e); }
}
const pushStatus = () => (pref("push", "1") !== "1" ? "Off" : Capacitor.getPlatform() !== "android" ? "Android only" : pushTok ? "On" : pushErr ? "Problem" : "Starting…");
function pushToggle() {
  if (Capacitor.getPlatform() !== "android") return toast("Push notifications work on Android only");
  const on = pref("push", "1") === "1"; if (on && !pushTok && pushErr) toast("Push problem: " + pushErr);
  setPref("push", on ? "0" : "1"); if (!on) initPush(); sendTok(); refreshPg();
}

(async () => {
  await vault.init(); let coldOpened = false; // with encrypted data the PIN is asked first, so do not ask a second time
  if (vault.locked()) { applyTheme(); await new Promise((ok) => { bootUnlocked = ok; lock(); }); coldOpened = true; }
  applyTheme();
  const first = localStorage.getItem("mess.identity.v1") ? "" : await onboarding();
  if (first === "restored" || first === "signed-in") {
    applyTheme();
    if (first === "restored" && accountType() === "permanent") setPref("rekey", JSON.stringify(Object.entries(contacts()).filter(([, c]) => c.state === "ok" && !c.g && !c.b).map(([id]) => id)));
  }
  me = await loadOrCreateIdentity(); await initSignal();
  connect(me, onMsg, (s) => ($("st").textContent = /^Disconnected/.test(s) ? "Offline" : ""), (ws) => { wsRef = ws; ws.send(JSON.stringify({ t: "prekeys", b: JSON.stringify(myBundle()) })); flushQ(); initPush(); sendTok(); sendBg(); if (pref("pfv", "") !== "21") { setPref("pfv", "21"); broadcastProfile(); } rekey(); retryInbox(); }, pres.incoming);
  pres.init(me, (id) => id === cur && setStatus());
  applyLang(); syncBar(); applyIns(); setTimeout(applyIns, 400); setTimeout(applyIns, 1500); addEventListener("resize", applyIns); show("list"); purge(); if (!coldOpened) lock();
  const autoSync = () => syncNow(me).catch(() => {});
  setInterval(() => { setStatus(); if (curView !== "chat" || document.hidden) pres.watch(null); }, 15000);
  document.addEventListener("visibilitychange", () => { if (document.hidden) pres.goingAway(); else if (curView === "chat" && cur) { const c = contacts()[cur]; pres.watch(null); pres.watch(c && !c.g && !c.b && !isRecipient(c) ? cur : null); } });
  const driveTick = () => { try { if (gd.available() && !document.hidden && !vault.locked() && $("lock").hidden && gd.due()) gd.backupNow(accountType(), { auto: true }).catch(() => {}); } catch {} };
  setTimeout(driveTick, 20000); setInterval(driveTick, 60000); document.addEventListener("visibilitychange", driveTick);
  autoSync(); setInterval(autoSync, 15000); addEventListener("online", autoSync); document.addEventListener("visibilitychange", autoSync);
  if (first === "new-permanent") signupScreen(me, (ok) => toast(ok ? "Permanent account ready" : "Not permanent yet. You → Account"));
})();
