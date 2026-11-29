import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";
import { App } from "@capacitor/app";
import { mput, mget, mdel, mkeys } from "./media.js";
import pkg from "../package.json";
import QRCode from "qrcode";
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import jsQR from "jsqr";
import { BiometricAuth } from "@aparajita/capacitor-biometric-auth";
import { loadOrCreateIdentity } from "./identity.js";
import { connect, RELAY } from "./relay.js";
import { initSignal, myBundle, myIk, startSession, encrypt, decrypt, safety, resetPeer } from "./signal.js";
import { contacts, saveContact, chat, saveChat, addMsg, patchMsg, myName, setMyName, pref, setPref } from "./data.js";

const $ = (i) => document.getElementById(i);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const toast = (s) => { const t = $("toast"); t.textContent = tr(s); t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 3000); };
let me, cur = null, q = Promise.resolve(), stream = null;
const run = (fn) => { const p = q.then(fn); q = p.catch(() => {}); return p; }; // ratchet অবস্থা একটা একটা করে বদলায়
let curView = "list", lastMain = "list";
const MAIN = ["list", "grp", "bro", "you"];
const show = (v) => {
  for (const x of [...MAIN, "chat", "add", "pg", "info"]) $(x).hidden = x !== v;
  $("tabs").hidden = !MAIN.includes(v); curView = v; if (MAIN.includes(v)) lastMain = v;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === v));
  if (v === "list") renderList(); if (v === "you") renderYou();
};

let replyTo = null, showArch = false;
const GONE = "🚫 This message was deleted";
const uid = () => crypto.randomUUID().slice(0, 8);
const chatExtra = [];
const sheet = (items) => {
  const s = $("sheet");
  s.innerHTML = items.map(([l], i) => `<button data-i="${i}" class="${[...l].length < 3 ? "em" : ""}">${esc(tr(l))}</button>`).join("") + '<button data-i="x" class="cx">Cancel</button>';
  s.hidden = false;
  s.onclick = (e) => { const i = e.target.dataset?.i; if (i === undefined) return; s.hidden = true; if (i !== "x") items[i][1](); };
};
const tx = (id, obj) => run(async () => {
  const e = await encrypt(id, JSON.stringify(obj));
  const r = await fetch(`${RELAY}/send/${id}`, { method: "POST", body: btoa(JSON.stringify({ f: me.id, ...e })) });
  if (r.status !== 202) throw new Error("Relay " + r.status);
});

function renderMsgs() {
  if (!cur) return;
  const f = $("csq").value.toLowerCase(); let last = "", side = null, out = "";
  for (const m of chat(cur)) {
    if (f && !m.x.toLowerCase().includes(f)) continue;
    const dl = dayLabel(m.t); if (dl !== last) { out += `<div class="dsep"><span>${esc(dl)}</span></div>`; last = dl; side = null; }
    if (m.s) { out += `<div class="b s">${esc(tr(m.x))}</div>`; side = null; continue; }
    const re = Object.values(m.re || {}).join(""), tail = side !== m.o; side = m.o;
    out += `<div class="b ${m.o ? "o" : "i"}${tail ? " tail" : ""}${m.d ? " d" : ""}" data-i="${m.i}">${m.fw ? `<div class="fwl">${ic("fwd", 12)} Forwarded</div>` : ""}${m.r ? `<div class="q">${esc(m.r.x)}</div>` : ""}${m.mt === "img" && !m.d ? `<div class="pic" data-mid="${m.mid}" style="aspect-ratio:${m.w || 4}/${m.h || 3}"></div>${m.cap ? `<span class="tx">${esc(m.cap)}</span>` : ""}` : `<span class="tx">${esc(m.d ? (m.o ? "You deleted this message" : "This message was deleted") : m.x)}</span>`}<span class="meta">${m.st ? ic("star", 11) + " " : ""}${clock(m.t)}${m.o && !m.d ? " " + ic("check", 13) : ""}</span>${re ? `<span class="re">${esc(re)}</span>` : ""}</div>`;
  }
  $("msgs").innerHTML = out; $("msgs").scrollTop = 1e9; hydrate();
}
function openChat(id) {
  cur = id; replyTo = null; $("rb").hidden = true; $("csq").value = ""; $("csq").hidden = true;
  const c = contacts()[id];
  $("cname").textContent = c.name; $("chav").innerHTML = avatar(c, c.name); $("cabout").textContent = c.about || ""; $("req").hidden = c.state !== "pending"; $("warn").hidden = !c.warn; applyWp(c);
  renderMsgs(); show("chat");
}

async function send() {
  const x = $("inp").value.trim(), id = cur; if (!x || !id) return;
  const msg = { i: uid(), o: 1, x, t: Date.now(), ...(replyTo && { r: replyTo }), ...(contacts()[id]?.dis && { exp: Date.now() + contacts()[id].dis * 1000 }) };
  $("inp").value = ""; syncBar();
  try {
    await tx(id, { k: "m", i: msg.i, x, n: pref("v.n", "contacts") !== "none" ? myName() : "", ...(msg.r && { r: msg.r }) });
    addMsg(id, msg); playSent(); replyTo = null; $("rb").hidden = true;
  } catch (e) { toast("Couldn't send: " + e.message); $("inp").value = x; syncBar(); }
  renderMsgs();
}

function chatMenu() {
  const id = cur, c = contacts()[id], set = (p) => { saveContact(id, p); openChat(id); };
  sheet([
    [c.pin ? "📌 Unpin" : "📌 Pin", () => set({ pin: !c.pin })],
    [c.arch ? "Unarchive" : "🗄 Archive", () => { saveContact(id, { arch: !c.arch }); show("list"); }],
    [c.mute ? "🔔 Unmute" : "🔇 Mute", () => set({ mute: !c.mute })],
    ["🎨 Wallpaper", () => sheet([["Default", () => set({ wp: "" })], ["Green", () => set({ wp: "#0d2b25" })], ["Blue", () => set({ wp: "#0f2233" })], ["Purple", () => set({ wp: "#241a35" })]])],
    ...chatExtra.map((f) => f(id, c)),
  ]);
}

const applyTheme = () => { document.documentElement.dataset.theme = pref("theme", "dark"); statusIcons(); applyWpVar(); };
const seen = new Set();
const onMsg = (m) => run(async () => {
  if (seen.has(m.id)) return; seen.add(m.id);
  let fr;
  try {
    const { f, t, b } = JSON.parse(atob(m.d)), c = contacts()[(fr = f)];
    if (c?.state === "blocked") return;
    const p = JSON.parse(await decrypt(f, t, b)), k = p.k || "m";
    if (k === "m") {
      if (!c) saveContact(f, { name: p.n || "BlinQ " + f.slice(0, 5), state: "pending" });
      addMsg(f, { i: p.i || uid(), o: 0, x: String(p.x), t: Date.now(), ...(c?.dis && { exp: Date.now() + c.dis * 1000 }), ...(p.r && { r: { i: p.r.i, x: String(p.r.x) } }), ...(p.fw && { fw: 1 }) });
      if (!c?.mute) playRecv();
    } else if (k === "re") patchMsg(f, p.i, (x) => (x.re = { ...x.re, them: String(p.e).slice(0, 8) }));
    else if (k === "del") patchMsg(f, p.i, (x) => { if (!x.o) { if (x.mid) mdel("m:" + x.mid); Object.assign(x, { x: GONE, d: 1, re: {} }); } });
    else if (k === "dis" && c && [0, 3600, 86400, 604800].includes(p.s)) setDis(f, p.s, false);
    else if (k === "pf") gotProfile(f, p);
    else if (k === "mc") await gotChunk(f, p);
    cur === f ? renderMsgs() : $("list").hidden || renderList();
  } catch (e) {
    if (fr && contacts()[fr] && /identity|trust/i.test(e.message)) { saveContact(fr, { warn: true }); if (cur === fr) openChat(fr); toast("⚠️ Safety code changed"); }
    else toast("Decryption failed: " + e.message);
  }
});

async function addFromText(txt) {
  let d; try { d = JSON.parse(txt); if (d.v !== 1 || !d.id || !d.ik) throw 0; } catch { return toast("Invalid QR"); }
  if (d.id === me.id) return toast("This is your own QR");
  try {
    const r = await fetch(`${RELAY}/prekeys/${d.id}`); if (!r.ok) throw new Error("The other person hasn't been online yet");
    const bundle = JSON.parse(await r.text());
    if (bundle.ik !== d.ik) throw new Error("Key mismatch, possible impersonation!"); // QR-ই বিশ্বাসের উৎস
    await run(() => startSession(d.id, bundle));
    saveContact(d.id, { name: d.n || "BlinQ " + d.id.slice(0, 5), state: "ok" });
    toast("Contact added"); openChat(d.id); sendProfile(d.id);
  } catch (e) { toast(e.message); }
}

const stopCam = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; $("vid").hidden = true; };
async function startCam() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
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
  } catch (e) { stopCam(); toast("Camera failed to start (" + (e.name || e.message) + "). Check BlinQ's camera permission in settings, or tap 'Take photo to scan'"); }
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
const drawQR = () => QRCode.toDataURL(qrText(), { width: 280, margin: 2 }).then((u) => ($("qr").src = u));
async function saveQR() {
  try {
    const url = await QRCode.toDataURL(qrText(), { width: 640, margin: 4 });
    if (Capacitor.isNativePlatform()) {
      const r = await Filesystem.writeFile({ path: "blinq-qr.png", data: url.split(",")[1], directory: Directory.Cache });
      await Share.share({ title: "My BlinQ QR", url: r.uri }); // শেয়ার শিট থেকে সেভ বা পাঠান
    } else { const a = document.createElement("a"); a.href = url; a.download = "blinq-qr.png"; a.click(); }
  } catch (e) { if (!/cancel/i.test(String(e.message))) toast("Couldn't save: " + e.message); }
}
$("saveqr").onclick = saveQR;
// ---- v0.6.0: নতুন চেহারা (ট্যাব, You, ভাষা) ----
const lang = () => "en";
const tr = (x) => x;
const t = (_bn, en) => en;

const IC = {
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
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2-.6-1.2.2-2.5 1.6-2.5H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16" cy="10" r="1"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4"/>',
  storage: '<path d="M8 20V5M8 5L4.5 8.5M8 5l3.5 3.5M16 4v15M16 19l-3.5-3.5M16 19l3.5-3.5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5M12 17h.01"/>',
  heart: '<path d="M12 20s-8-5-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.5C20 15 12 20 12 20z"/>',
  send: '<path d="M4 12l16-8-6 16-3-7z"/>',
  star: '<path d="M12 4l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z"/>',
  timer: '<circle cx="12" cy="13" r="7"/><path d="M12 9v4l2 2M10 3h4"/>',
  trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6"/>',
  reply: '<path d="M10 7L4 12l6 5M4 12h10a6 6 0 0 1 6 6"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1"/>',
  check: '<path d="M5 12l4 4 10-10"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13.5" r="3.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M4 17l5-4 4 3 3-2 4 3"/>',
  file: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  fwd: '<path d="M14 7l6 5-6 5M20 12H9a5 5 0 0 0-5 5"/>',
};
const ic = (n, s = 22) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${IC[n]}</svg>`;
const avatar = (v, name, big) => v?.photo ? `<img class="av${big ? " big" : ""}" src="${esc(v.photo)}">` : `<div class="av${big ? " big" : ""}">${esc((name || "?")[0] || "?")}</div>`;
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
  $("ltitle").textContent = showArch ? t("Archived", "Archived") : t("Chats", "Chats");
  const rows = Object.entries(contacts()).filter(([, v]) => v.state !== "blocked" && !!v.arch === showArch)
    .map(([id, v]) => ({ id, v, m: chat(id).at(-1) }))
    .filter(({ v, m }) => !f || v.name.toLowerCase().includes(f) || m?.x.toLowerCase().includes(f))
    .sort((a, b) => !!b.v.pin - !!a.v.pin || (b.m?.t || 0) - (a.m?.t || 0))
    .map(({ id, v, m }) => `<div class="row" data-id="${id}">${avatar(v, v.name)}<div class="rt"><div class="rn"><b>${v.pin ? "📌 " : ""}${esc(v.name)}${v.state === "pending" ? esc(" " + tr("(request)")) : ""}</b><small>${m ? fmt(m.t) : ""}</small></div><small>${esc(m ? tr(m.x) : "")}${v.mute ? " 🔇" : ""}</small></div></div>`);
  $("rows").innerHTML = rows.join("") || `<p class="empty">${esc(tr(showArch ? "Archive is empty" : "No chats yet. Tap + to add a contact."))}</p>`;
  document.querySelectorAll(".row").forEach((r) => (r.onclick = () => openChat(r.dataset.id)));
}

// প্রোফাইল শেয়ার
const profilePayload = () => { const v = (k) => pref("v." + k, "contacts") !== "none"; return { k: "pf", ...(v("a") && { a: pref("about", "") }), ...(v("p") && { p: pref("photo", "") }), ...(v("n") && { n: myName() }) }; };
const sendProfile = (id) => tx(id, profilePayload()).catch(() => {});
const broadcastProfile = () => Object.entries(contacts()).filter(([, c]) => c.state === "ok").forEach(([id]) => sendProfile(id));
function gotProfile(f, p) {
  const c = contacts()[f], u = {};
  if (!c) { u.name = (p.n && String(p.n).slice(0, 30)) || "BlinQ " + f.slice(0, 5); u.state = "pending"; }
  if (typeof p.a === "string") u.about = p.a.slice(0, 60);
  if (typeof p.p === "string") u.photo = p.p.length <= 40000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.p) ? p.p : "";
  if (p.n) { u.pname = String(p.n).slice(0, 30); if (c && !c.renamed) u.name = u.pname; }
  saveContact(f, u);
}
chatExtra.push((id, c) => [t("✏️ Rename", "✏️ Rename"), () => { const n = prompt(t("New name", "New name"), c.name); if (n && n.trim()) { saveContact(id, { name: n.trim().slice(0, 30), renamed: true }); openChat(id); } }]);

// You ট্যাব ও পেজ
let curPg = null, photoTmp = "";
function card(p, items) {
  const c = document.createElement("div"); c.className = "card";
  items.forEach(({ i, l, v, f }) => { const r = document.createElement("div"); r.className = "r"; r.innerHTML = `${i ? ic(i) : ""}<span class="l">${esc(l)}</span>${v ? `<span class="v">${esc(v)}</span>` : ""}${f ? ic("chev", 18) : ""}`; if (f) r.onclick = f; c.append(r); });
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
const copyId = () => navigator.clipboard?.writeText(me.id).then(() => toast(t("Copied", "Copied")), () => {});
function renderYou() {
  const name = myName() || t("Set your name", "Set your name"), about = pref("about", "");
  $("you").innerHTML = `<div class="top"><button class="cb" id="ys">${ic("search")}</button><span></span><button class="cb" id="yq">${ic("scan")}</button><button class="cb" id="ye">${ic("pencil")}</button></div>
<input id="ysq" class="sq" hidden placeholder="${esc(t("Search settings", "Search settings"))}">
<div class="prof">${about ? `<div class="note">${esc(about)}</div>` : ""}<div id="yav">${avatar({ photo: pref("photo", "") }, name, 1)}</div><h2>${esc(name)}</h2><small id="idl">ID: ${esc(me.id.slice(0, 8))}…</small></div><div id="ym"></div>`;
  $("ys").onclick = () => { $("ysq").hidden = !$("ysq").hidden; $("ysq").value = ""; youMenu(""); };
  $("ysq").oninput = (e) => youMenu(e.target.value);
  $("yq").onclick = () => { show("add"); drawQR(); };
  $("ye").onclick = $("yav").onclick = () => openPg("edit");
  $("idl").onclick = copyId; youMenu("");
}
const VIS = () => ({ all: t("Everyone", "Everyone"), contacts: t("Contacts only", "Contacts only"), none: t("Nobody", "Nobody") });
const visRow = (k, l) => ({ l, v: VIS()[pref("v." + k, "contacts")], f: () => sheet(Object.entries(VIS()).map(([x, lb]) => [lb, () => { setPref("v." + k, x); refreshPg(); }])) });
const optSheet = (opts, key) => sheet(opts.map(([v, l]) => [l, () => { setPref(key, v); refreshPg(); applyTheme(); applyLang(); }]));
const AL = () => [[0, t("Immediately", "Immediately")], [30, t("30 seconds", "30 seconds")], [60, t("1 minute", "1 minute")], [300, t("5 minutes", "5 minutes")]];
const onOff = (k) => (pref(k, "0") === "1" ? t("On", "On") : t("Off", "Off"));
async function changePin() {
  if (pinSet() && !(await verifyPin(prompt(t("Current PIN", "Current PIN")) || ""))) return toast(t("Wrong PIN", "Wrong PIN"));
  const p = prompt(t("New PIN (4-8 digits)", "New PIN (4-8 digits)"));
  if (!/^\d{4,8}$/.test(p || "")) return toast(t("Enter a 4-8 digit PIN", "Enter a 4-8 digit PIN"));
  await setPin(p); toast(t("PIN set", "PIN set")); refreshPg();
}
async function offPin() { if (!(await verifyPin(prompt("PIN") || ""))) return toast(t("Wrong PIN", "Wrong PIN")); setPref("pin", ""); setPref("bio", "0"); setPref("plen", "0"); refreshPg(); }
async function toggleBio() {
  if (!pinSet()) return toast(t("Set a PIN first", "Set a PIN first"));
  if (pref("bio", "0") === "1") { setPref("bio", "0"); return refreshPg(); }
  try {
    if (!(await BiometricAuth.checkBiometry()).isAvailable) return toast(t("Biometric not available on this phone", "Biometric not available on this phone"));
    await BiometricAuth.authenticate({ reason: t("Verify", "Verify") }); setPref("bio", "1"); refreshPg();
  } catch { toast(t("Biometric failed", "Biometric failed")); }
}
const PG = {
  account: [["Account", "Account"], (b) => card(b, [{ i: "key", l: t("Your ID", "Your ID"), v: me.id.slice(0, 10) + "…", f: copyId }, { l: t("Backup", "Backup"), v: t("Coming soon", "Coming soon") }, { l: t("Delete all data", "Delete all data"), f: () => confirm("All chats, contacts and keys will be erased. Sure?") && wipe() }])],
  privacy: [["Privacy", "Privacy"], (b) => {
    card(b, [visRow("n", t("Who sees my name", "Who sees my name")), visRow("p", t("Who sees my photo", "Who sees my photo")), visRow("a", t("Who sees my About", "Who sees my About"))]);
    card(b, [
      { i: "lock", l: t("App lock (PIN)", "App lock (PIN)"), v: pinSet() ? t("On", "On") : t("Off", "Off"), f: () => sheet([[t("Set / change PIN", "Set / change PIN"), changePin], ...(pinSet() ? [[t("Turn off PIN", "Turn off PIN"), offPin]] : [])]) },
      { l: t("Biometric", "Biometric"), v: onOff("bio"), f: toggleBio },
      { l: t("Auto-lock", "Auto-lock"), v: (AL().find(([s]) => String(s) === pref("al", "30")) || [])[1], f: () => optSheet(AL(), "al") },
      { l: t("10 wrong PINs erase all data", "10 wrong PINs erase all data") },
    ]);
    card(b, [{ l: t("Blocked contacts", "Blocked contacts"), v: String(Object.values(contacts()).filter((c) => c.state === "blocked").length), f: () => openPg("blocked") }]);
  }],
  blocked: [["Blocked contacts", "Blocked contacts"], (b) => {
    const l = Object.entries(contacts()).filter(([, c]) => c.state === "blocked").map(([id, c]) => ({ l: c.name, v: t("Unblock", "Unblock"), f: () => { saveContact(id, { state: "ok" }); refreshPg(); } }));
    l.length ? card(b, l) : (b.innerHTML = `<p class="empty">${esc(t("No blocked contacts", "No blocked contacts"))}</p>`);
  }],
  chatsp: [["Chats", "Chats"], (b) => card(b, [{ l: t("Archived chats", "Archived chats"), f: () => { showArch = true; show("list"); } }])],
  appearance: [["Appearance", "Appearance"], (b) => card(b, [
    { i: "palette", l: t("Theme", "Theme"), v: pref("theme", "dark") === "dark" ? t("Dark", "Dark") : t("Light", "Light"), f: () => optSheet([["dark", t("Dark", "Dark")], ["light", t("Light", "Light")]], "theme") },
  ])],
  notif: [["Notifications", "Notifications"], (b) => card(b, [
    { i: "bell", l: "Message sound", v: pref("snd", "1") === "1" ? "On" : "Off", f: () => { setPref("snd", pref("snd", "1") === "1" ? "0" : "1"); refreshPg(); } },
    { l: "Sound", v: TONE_NAMES[pref("tone", "chime")], f: () => sheet(Object.entries(TONE_NAMES).map(([k, n]) => [n, () => { setPref("tone", k); beep(TONES[k]); refreshPg(); }])) },
    { l: "Sent sound", v: pref("sndsent", "1") === "1" ? "On" : "Off", f: () => { setPref("sndsent", pref("sndsent", "1") === "1" ? "0" : "1"); refreshPg(); } },
    { l: "Push notifications", v: "Coming soon" },
  ])],
  storage: [["Storage and data", "Storage and data"], (b) => {
    const ids = Object.keys(contacts());
    card(b, [{ l: t("Chats", "Chats"), v: String(ids.length) }, { l: t("Messages", "Messages"), v: String(ids.reduce((n, id) => n + chat(id).length, 0)) }, { l: t("Clear all chats", "Clear all chats"), f: () => confirm(t("All messages will be deleted. Sure?", "All messages will be deleted. Sure?")) && (ids.forEach((id) => { chat(id).forEach((x) => x.mid && mdel("m:" + x.mid)); saveChat(id, []); }), refreshPg()) }]);
  }],
  help: [["Help and feedback", "Help and feedback"], (b) => card(b, [{ i: "help", l: t("Version", "Version"), v: "v" + pkg.version }, { l: "BlinQ", v: t("Encrypted messaging", "Encrypted messaging") }])],
  edit: [["Edit profile", "Edit profile"], (b) => {
    photoTmp = pref("photo", "");
    b.innerHTML = `<div class="prof" id="epw"></div><div class="card form"><label>${esc(t("Name", "Name"))}<input id="en" maxlength="30"></label><label>About<input id="ea" maxlength="60"></label></div>
<div class="card"><div class="r" id="ech"><span class="l">${esc(t("Change photo", "Change photo"))}</span></div><div class="r" id="erm"><span class="l">${esc(t("Remove photo", "Remove photo"))}</span></div></div>
<div style="padding:0 16px"><button id="esv" style="width:100%">${esc(t("Save", "Save"))}</button></div><input type="file" id="ef" accept="image/*" hidden>`;
    $("en").value = myName(); $("ea").value = pref("about", "");
    const paint = () => ($("epw").innerHTML = avatar({ photo: photoTmp }, $("en").value || "?", 1));
    paint(); $("en").oninput = paint;
    $("ech").onclick = () => $("ef").click(); $("erm").onclick = () => { photoTmp = ""; paint(); };
    $("ef").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const bmp = await createImageBitmap(f), s = Math.min(bmp.width, bmp.height), c = document.createElement("canvas");
      c.width = c.height = 96; c.getContext("2d").drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, 96, 96);
      photoTmp = c.toDataURL("image/jpeg", 0.7); paint(); e.target.value = "";
    };
    $("esv").onclick = () => { setMyName($("en").value.trim()); setPref("about", $("ea").value.trim()); setPref("photo", photoTmp); broadcastProfile(); toast(t("Saved", "Saved")); show("you"); };
  }],
};
function openPg(k) { curPg = k; const [[b, e], fn] = PG[k]; $("pgt").textContent = t(b, e); $("pgb").innerHTML = ""; fn($("pgb")); show("pg"); }
const refreshPg = () => curPg && openPg(curPg);

$("dotsb").onclick = () => sheet([[showArch ? t("Chats", "Chats") : t("Archived chats", "Archived chats"), () => { showArch = !showArch; renderList(); }], [t("Add contact", "Add contact"), () => { show("add"); drawQR(); }]]);
$("scanb").onclick = () => { show("add"); drawQR(); startCam(); };
$("addb").onclick = () => { show("add"); drawQR(); };
$("sq").oninput = renderList;
$("csb").onclick = () => { $("csq").hidden = !$("csq").hidden; $("csq").value = ""; renderMsgs(); };
$("csq").oninput = renderMsgs;
$("menu").onclick = chatMenu;
$("msgs").onclick = (e) => { const b = e.target.closest(".b"); if (b) msgMenu(b.dataset.i); };
$("rbx").onclick = () => { replyTo = null; $("rb").hidden = true; };
$("myname").onchange = (e) => { setMyName(e.target.value.trim()); drawQR(); };
$("cam").onclick = startCam;
$("back").onclick = () => { cur = null; show("list"); };
$("back2").onclick = () => { stopCam(); show("list"); };
$("pgback").onclick = () => goBack();
$("snd").onclick = send;
$("inp").onkeydown = (e) => { if (e.key === "Enter") send(); };
$("acc").onclick = () => { saveContact(cur, { state: "ok" }); $("req").hidden = true; sendProfile(cur); };
$("blk").onclick = () => { saveContact(cur, { state: "blocked" }); cur = null; show("list"); };

// ---- v0.4.0: নিরাপত্তা ----
const DIS = { 3600: "1 hour", 86400: "1 day", 604800: "7 days" };
const wipe = () => { localStorage.clear(); indexedDB.deleteDatabase("blinq-media"); setTimeout(() => location.reload(), 300); };
const pinSet = () => !!pref("pin", "");
const rnd = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
async function hashPin(pin, salt) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 200000, hash: "SHA-256" }, k, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}
async function setPin(p) { const s = rnd(); setPref("pin", s + ":" + (await hashPin(p, s))); setPref("plen", p.length); }
async function verifyPin(p) { const [s, h] = pref("pin", ":").split(":"); return !!p && (await hashPin(p, s)) === h; }
const unlock = () => { setPref("fails", "0"); $("lock").hidden = true; purge(); };
let pinBuf = "";
const dots = () => ($("dots").textContent = "●".repeat(pinBuf.length) || "—");
async function tryBio() { if (pref("bio", "0") !== "1") return; try { await BiometricAuth.authenticate({ reason: "Unlock BlinQ" }); unlock(); } catch {} }
function lock() { if (!pinSet()) return; $("lock").hidden = false; buildKp(); pinBuf = ""; dots(); $("lerr").textContent = ""; $("bio").hidden = pref("bio", "0") !== "1"; tryBio(); }

// Disappearing messages মেসেজ
function purge() {
  const n = Date.now();
  for (const id of Object.keys(contacts())) { const m = chat(id), k = m.filter((x) => !x.exp || x.exp > n); if (k.length !== m.length) { m.filter((x) => x.mid && x.exp && x.exp <= n).forEach((x) => mdel("m:" + x.mid)); saveChat(id, k); } }
  if (cur) renderMsgs(); if (!$("list").hidden) renderList();
}
function setDis(id, s, mine) {
  saveContact(id, { dis: s });
  addMsg(id, { i: uid(), o: 0, s: 1, x: "⏳ Disappearing messages: " + (DIS[s] || "Off"), t: Date.now() });
  if (mine) tx(id, { k: "dis", s }).catch((e) => toast(e.message));
  if (cur === id) renderMsgs();
}
chatExtra.push((id, c) => ["⏳ Disappearing messages" + (c.dis ? ": " + DIS[c.dis] : ""), () => sheet([["Off", 0], ["1 hour", 3600], ["1 day", 86400], ["7 days", 604800]].map(([l, s]) => [l, () => setDis(id, s, true)]))]);
chatExtra.push((id, c) => ["🔐 Safety code", () => { const s = safety(id); alert(s ? `You and ${c.name}'s code (must be identical on both phones):\n\n${s}\n\nCompare in person or by phone.` : "Code not ready yet, exchange a message first."); }]);

$("unl").onclick = async () => {
  if (await verifyPin(pinBuf)) { if (!plen()) setPref("plen", pinBuf.length); return unlock(); }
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
const playRecv = () => pref("snd", "1") === "1" && beep(TONES[pref("tone", "chime")] || TONES.chime);
const playSent = () => pref("sndsent", "1") === "1" && beep([[1046, 0]], 0.08);

const applyIns = () => { try { const [a, b] = window.BlinqNative.insets().split(","); const r = document.documentElement.style; r.setProperty("--sat", a + "px"); r.setProperty("--sab", b + "px"); } catch {} };
const statusIcons = () => { try { window.BlinqNative.setDark(pref("theme", "dark") === "dark"); } catch {} };

function goBack() {
  if (!$("lock").hidden) return true;
  for (const [id, fn] of [["mm", closeMM], ["emp", () => ($("emp").hidden = true)], ["att", () => ($("att").hidden = true)], ["fw", () => ($("fw").hidden = true)], ["pv", () => ($("pv").hidden = true)], ["vw", () => ($("vw").hidden = true)]]) if (!$(id).hidden) { fn(); return true; }
  if (curView === "info") { openChat(cur); return true; }
  if (!$("sheet").hidden) { $("sheet").hidden = true; return true; }
  if (stream) { stopCam(); return true; }
  if (curView === "chat" && !$("csq").hidden) { $("csb").click(); return true; }
  if (curView === "pg") { if (curPg === "blocked") openPg("privacy"); else if (curPg === "starred") openInfo(cur); else show("you"); return true; }
  if (curView === "add") { stopCam(); show(lastMain); return true; }
  if (curView === "chat") { cur = null; show("list"); return true; }
  if (curView !== "list") { show("list"); return true; }
  if (showArch) { showArch = false; renderList(); return true; }
  return false;
}
App.addListener("backButton", () => { if (!goBack()) App.exitApp(); });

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
const copyMsg = (m) => (m.mt === "img" && !m.cap ? toast("Nothing to copy") : navigator.clipboard?.writeText(m.cap || m.x)).then(() => toast("Copied"), () => toast("Couldn't copy"));
function react(m, e) {
  const id = cur, on = m.re?.me === e;
  patchMsg(id, m.i, (x) => { x.re = { ...x.re }; if (on) delete x.re.me; else x.re.me = e; });
  tx(id, { k: "re", i: m.i, e: on ? "" : e }).catch((er) => toast(er.message)); renderMsgs();
}
function delMenu(m) {
  const id = cur;
  sheet([["Delete for me", () => { if (m.mid) mdel("m:" + m.mid); saveChat(id, chat(id).filter((x) => x.i !== m.i)); renderMsgs(); }],
    ...(m.o && !m.d ? [["Delete for everyone", () => tx(id, { k: "del", i: m.i }).then(() => { patchMsg(id, m.i, (x) => { if (x.mid) mdel("m:" + x.mid); Object.assign(x, { x: "You deleted this message", d: 1, re: {} }); }); renderMsgs(); }).catch((er) => toast(er.message))]] : [])]);
}
const moreMenu = (m) => sheet([["Forward", () => fwPick(m)], [m.st ? "Unstar" : "Star", () => { patchMsg(cur, m.i, (x) => (x.st = !x.st)); renderMsgs(); }]]);
function fwPick(m) {
  const list = Object.entries(contacts()).filter(([, c]) => c.state === "ok"); if (!list.length) return toast("No contacts to forward to");
  const sel = new Set(), p = $("fw");
  const draw = () => { p.innerHTML = `<header><button id="fwx">✕</button><b>Forward to</b><button id="fwgo" ${sel.size ? "" : "disabled"}>Send${sel.size ? " (" + sel.size + ")" : ""}</button></header>${list.map(([id, c]) => `<div class="row${sel.has(id) ? " on" : ""}" data-id="${id}">${avatar(c, c.name)}<div class="rt"><b>${esc(c.name)}</b></div>${sel.has(id) ? ic("check", 20) : ""}</div>`).join("")}`; p.hidden = false; };
  draw();
  p.onclick = async (e) => {
    if (e.target.closest("#fwx")) { p.hidden = true; return; }
    if (e.target.closest("#fwgo")) { p.hidden = true; for (const id of sel) { try { await (m.mt === "img" && !m.d ? sendImage(id, await mget("m:" + m.mid), m.w, m.h, m.cap || "", { fw: 1 }) : sendMsg(id, m.x, { fw: 1 })); } catch (er) { toast("Couldn't send: " + er.message); } } toast("Forwarded"); if (cur) renderMsgs(); return; }
    const r = e.target.closest(".row"); if (!r) return; const id = r.dataset.id;
    sel.has(id) ? sel.delete(id) : sel.size < 5 ? sel.add(id) : toast("You can select up to 5 chats"); draw();
  };
}
function closeMM() { $("mm").hidden = true; $("mm").innerHTML = ""; }
function openMsgMenu(i, el) {
  const m = chat(cur).find((x) => x.i === i); if (!m || m.s) return;
  const r = el.getBoundingClientRect(), mine = !!m.o, mm = $("mm");
  const items = m.d ? [["Delete", "trash", () => delMenu(m), 1]] : [["Reply", "reply", () => startReply(m)], ["Copy", "copy", () => copyMsg(m)], ["Delete", "trash", () => delMenu(m), 1], ["More…", "dots", () => moreMenu(m)]];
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
$("snd").onclick = () => ($("inp").value.trim() ? send() : toast("Voice messages are coming soon"));
$("cam2").onclick = () => $("pcam").click();
$("emo").onclick = () => picker((e) => { const i = $("inp"); i.setRangeText(e, i.selectionStart, i.selectionEnd, "end"); syncBar(); }, true);
$("plus").onclick = () => { $("att").innerHTML = `<div class="ap">${[["image", "Photos", "p"], ["camera", "Camera", "c"], ["file", "Document", ""], ["you", "Contact", ""]].map(([i, l, a]) => `<button data-a="${a}">${ic(i, 28)}<span>${l}</span></button>`).join("")}</div>`; $("att").hidden = false; };
$("att").onclick = (e) => { $("att").hidden = true; const b = e.target.closest("button"); if (!b) return; if (b.dataset.a === "p") $("pimg").click(); else if (b.dataset.a === "c") $("pcam").click(); else toast("Coming soon"); };

function wpTile(dark) {
  const P = { be: '<path d="M4 6h16v10H11l-5 4v-4H4z"/><path d="M8 11q4 3 8 0M9.5 13l-.6 1.4M12 13.6v1.6M14.5 13l.6 1.4"/>', ey: '<path d="M3 11q9 8 18 0"/><path d="M6.5 14.2l-1.8 2.4M12 15.8v3M17.5 14.2l1.8 2.4"/>', lk: IC.lock, ky: IC.key, sh: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>', ht: IC.heart, st: IC.star, sp: '<path d="M12 3v6M12 15v6M3 12h6M15 12h6"/>', qb: '<circle cx="11" cy="11" r="7"/><path d="M15.5 15.5l4 4"/>', dt: '<circle cx="12" cy="12" r="2.5"/>' };
  const pos = [["be", 16, 20, -10, 1.3], ["lk", 108, 14, 12, 1.1], ["ht", 188, 28, -8, 1.1], ["ky", 58, 86, 18, 1.1], ["ey", 142, 92, -6, 1.3], ["sh", 12, 148, 8, 1.1], ["qb", 92, 158, -14, 1.2], ["st", 172, 158, 14, 1.0], ["sp", 130, 204, 0, 0.8], ["dt", 40, 208, 0, 0.9], ["be", 196, 204, 10, 1.0]];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240"><g fill="none" stroke="${dark ? "#fff" : "#4B3AA8"}" stroke-opacity="${dark ? 0.055 : 0.09}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${pos.map(([k, x, y, r, s]) => `<g transform="translate(${x} ${y}) scale(${s}) rotate(${r} 12 12)">${P[k]}</g>`).join("")}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
function applyWpVar() { document.documentElement.style.setProperty("--wp", wpTile(pref("theme", "dark") === "dark")); }
function applyWp(c) { const m = $("msgs"); m.style.backgroundColor = c.wp || ""; m.style.backgroundImage = c.nop ? "none" : ""; }
function wpMenu(id) { const set = (p) => { saveContact(id, p); openInfo(id); }; sheet([["Default", () => set({ wp: "", nop: false })], ["Pattern off", () => set({ nop: true })], ["Green", () => set({ wp: "#0d2b25", nop: false })], ["Blue", () => set({ wp: "#0f2233", nop: false })], ["Purple", () => set({ wp: "#241a35", nop: false })]]); }
const disMenu = (id) => sheet([["Off", 0], ["1 hour", 3600], ["1 day", 86400], ["7 days", 604800]].map(([l, s]) => [l, () => { setDis(id, s, true); openInfo(id); }]));
function showSafety(id) { const s = safety(id), c = contacts()[id]; alert(s ? `Your and ${c.name}'s safety code (must be identical on both phones):\n\n${s}\n\nCompare in person or by phone.` : "Code not ready yet, exchange a message first."); }
function openInfo(id) {
  const c = contacts()[id], b = $("infob"); cur = id;
  b.innerHTML = `<div class="prof">${c.about ? `<div class="note">${esc(c.about)}</div>` : ""}${avatar(c, c.name, 1)}<h2>${esc(c.name)}</h2><small>ID: ${esc(id.slice(0, 8))}…</small></div><div class="tiles"><button id="i-s">${ic("search")}<span>Search</span></button><button id="i-m">${ic("bell")}<span>${c.mute ? "Unmute" : "Mute"}</span></button></div>`;
  card(b, [{ i: "star", l: "Starred", v: String(chat(id).filter((m) => m.st).length), f: () => openPg("starred") }, { i: "palette", l: "Chat theme", f: () => wpMenu(id) }, { i: "timer", l: "Disappearing messages", v: c.dis ? DIS[c.dis] : "Off", f: () => disMenu(id) }, { i: "lock", l: "Safety code", f: () => showSafety(id) }]);
  card(b, [{ l: c.pin ? "Remove from Favourites" : "Add to Favourites", f: () => { saveContact(id, { pin: !c.pin }); openInfo(id); } }, { l: "Clear chat", f: () => confirm("Clear this chat?") && (chat(id).forEach((x) => x.mid && mdel("m:" + x.mid)), saveChat(id, []), openInfo(id)) }]);
  card(b, [{ l: "Block " + c.name, f: () => confirm("Block " + c.name + "?") && (saveContact(id, { state: "blocked" }), (cur = null), show("list")) }]);
  $("i-s").onclick = () => { openChat(id); $("csq").hidden = false; $("csq").focus(); };
  $("i-m").onclick = () => { saveContact(id, { mute: !c.mute }); openInfo(id); };
  show("info");
}
PG.starred = [["Starred", "Starred"], (b) => { const l = chat(cur).filter((m) => m.st).map((m) => ({ i: "star", l: m.x.slice(0, 80), v: clock(m.t), f: () => openChat(cur) })); l.length ? card(b, l) : (b.innerHTML = '<p class="empty">No starred messages</p>'); }];
$("infoback").onclick = () => openChat(cur);
$("infoedit").onclick = () => { const n = prompt("New name", contacts()[cur].name); if (n?.trim()) { saveContact(cur, { name: n.trim().slice(0, 30), renamed: true }); openInfo(cur); } };
$("chhd").onclick = $("chav").onclick = () => openInfo(cur);

// ---- v0.9.0: photos ----
const imgCache = new Map(), CHUNK = 24000;
function hydrate(root = document) {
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
async function sendImage(id, url, w, h, caption = "", extra = {}) {
  const b64 = url.split(",")[1], total = Math.ceil(b64.length / CHUNK), mid = uid() + uid();
  await mput("m:" + mid, url);
  for (let q = 0; q < total; q++) await tx(id, { k: "mc", i: mid, q, c: total, d: b64.slice(q * CHUNK, (q + 1) * CHUNK), ...(q === 0 && { w, h, cap: caption.slice(0, 500), nm: pref("v.n", "contacts") !== "none" ? myName() : "", ...(extra.fw && { fw: 1 }) }) });
  addMsg(id, { i: uid(), o: 1, x: caption || "📷 Photo", cap: caption, t: Date.now(), mt: "img", mid, w, h, ...extra, ...(contacts()[id]?.dis && { exp: Date.now() + contacts()[id].dis * 1000 }) });
}
async function gotChunk(f, p) {
  if (typeof p.i !== "string" || p.i.length > 40 || !Number.isInteger(p.q) || !Number.isInteger(p.c) || p.c < 1 || p.c > 40 || p.q < 0 || p.q >= p.c || typeof p.d !== "string" || p.d.length > 30000) return;
  if (!contacts()[f]) saveContact(f, { name: (p.nm && String(p.nm).slice(0, 30)) || "BlinQ " + f.slice(0, 5), state: "pending" });
  const c = contacts()[f]; if (c.state === "blocked") return;
  const key = `c:${f}:${p.i}:`; await mput(key + p.q, p.d);
  if (p.q === 0) await mput(key + "meta", { w: p.w | 0, h: p.h | 0, cap: String(p.cap || "").slice(0, 500), fw: p.fw ? 1 : 0 });
  const have = (await mkeys(key)).filter((k) => !String(k).endsWith("meta")).length; if (have < p.c) return;
  const meta = (await mget(key + "meta")) || {}; let b64 = ""; for (let n = 0; n < p.c; n++) b64 += (await mget(key + n)) || "";
  for (let n = 0; n < p.c; n++) await mdel(key + n); await mdel(key + "meta");
  if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length > 1.2e6) return;
  const mid = f.slice(0, 6) + p.i; await mput("m:" + mid, "data:image/jpeg;base64," + b64);
  addMsg(f, { i: uid(), o: 0, x: meta.cap || "📷 Photo", cap: meta.cap || "", t: Date.now(), mt: "img", mid, w: meta.w, h: meta.h, ...(meta.fw && { fw: 1 }), ...(c.dis && { exp: Date.now() + c.dis * 1000 }) });
  if (!c.mute) playRecv();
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
$("msgs").addEventListener("click", (e) => { const p = e.target.closest(".pic"); if (!p || Date.now() < noClick) return; mget("m:" + p.dataset.mid).then((u) => { if (!u) return; $("vw").innerHTML = `<img src="${u}"><button class="pvx">✕</button>`; $("vw").hidden = false; }); });
$("vw").onclick = () => ($("vw").hidden = true);
$("msgs").addEventListener("pointerup", () => { if (lp?.mode === "sw") noClick = Date.now() + 300; }, true);

(async () => {
  applyTheme();
  me = await loadOrCreateIdentity(); await initSignal();
  $("myname").value = myName();
  connect(me, onMsg, (s) => ($("st").textContent = tr(s)), (ws) => ws.send(JSON.stringify({ t: "prekeys", b: JSON.stringify(myBundle()) })));
  applyLang(); syncBar(); applyIns(); setTimeout(applyIns, 400); setTimeout(applyIns, 1500); addEventListener("resize", applyIns); show("list"); purge(); lock();
})();
