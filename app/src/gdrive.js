// v0.20.0: Google Drive backup (Android only). The encrypted file goes to the hidden app folder of the person's own Drive.
// The key made from the backup password is kept on this phone (in the store that the phone-encryption setting protects), so a backup can run without asking again.
import { pref, setPref } from "./data.js";
import { collect, makeSavedKey, sealSaved } from "./backup.js";

const API = "https://www.googleapis.com", NAME = "blinq-backup.json", KEY = "blinq.gdk", MAX = 150 * 1048576;
export const available = () => !!window.BlinqDrive;
const savedKey = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const enabled = () => pref("gd", "0") === "1" && !!savedKey();

// ---- Android bridge: answers come back through window.__gd ----
const waiting = new Map(); let seq = 0;
window.__gd = (id, r) => { const f = waiting.get(id); if (f) { waiting.delete(id); f(r); } };
const native = (fn, ...args) => new Promise((res, rej) => {
  const id = "c" + ++seq, timer = setTimeout(() => { waiting.delete(id); rej(new Error("Google did not answer")); }, 180000);
  waiting.set(id, (r) => { clearTimeout(timer); r.ok ? res(r) : rej(Object.assign(new Error(r.err || "Google error"), { code: r.code })); });
  try { window.BlinqDrive[fn](id, ...args); } catch (e) { clearTimeout(timer); waiting.delete(id); rej(e); }
});
// interactive=false never opens a Google screen: it fails with code "consent" if permission is missing.
const authorize = (interactive) => native("authorize", !!interactive).then((r) => r.token);
const unmetered = () => { try { return !!window.BlinqDrive.unmetered(); } catch { return true; } };

// ---- Drive REST (appDataFolder) ----
async function gfetch(token, url, init = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: "Bearer " + token, ...(init.headers || {}) } });
  if (!r.ok) throw new Error(r.status === 401 ? "Google sign-in expired. Try again" : r.status === 403 ? "Google Drive refused access (is the Drive API on?)" : "Google Drive error " + r.status);
  return r;
}
async function find(token) {
  const u = new URLSearchParams({ spaces: "appDataFolder", q: `name='${NAME}'`, fields: "files(id,modifiedTime,size)", pageSize: "1", orderBy: "modifiedTime desc" });
  return (await (await gfetch(token, `${API}/drive/v3/files?${u}`)).json()).files?.[0] || null;
}
async function put(token, text) {
  const f = await find(token), id = f?.id, b = "blinq" + Math.random().toString(36).slice(2);
  const meta = JSON.stringify(id ? { name: NAME } : { name: NAME, parents: ["appDataFolder"] });
  const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n`, text, `\r\n--${b}--`]);
  await gfetch(token, `${API}/upload/drive/v3/files${id ? "/" + id : ""}?uploadType=multipart&fields=id`, { method: id ? "PATCH" : "POST", headers: { "Content-Type": `multipart/related; boundary=${b}` }, body });
}

// ---- Backup ----
let busy = false;
// auto=true: silent (no Google screens), and waits for Wi-Fi when files are included.
export async function backupNow(type, { auto = false } = {}) {
  if (busy) return; busy = true;
  try {
    const files = pref("gdfiles", "0") === "1";
    if (auto && files && pref("gdwifi", "1") === "1" && !unmetered()) return; // try again later
    if (auto) setPref("gdtry", Date.now());
    const key = savedKey(); if (!key) throw new Error("Backup password is missing. Turn Google Drive backup off and on again");
    const token = await authorize(!auto);
    const text = await sealSaved(await collect(type, true, files), key);
    if (text.length > MAX) throw new Error("Backup is too large (" + Math.round(text.length / 1048576) + " MB). Turn off Files");
    await put(token, text);
    setPref("gdat", Date.now()); setPref("gderr", ""); setPref("gdsize", text.length);
  } catch (e) {
    setPref("gderr", e.code === "consent" ? "Google needs permission again. Tap Back up now" : e instanceof TypeError ? "No connection" : String(e.message || e).slice(0, 100));
    throw e;
  } finally { busy = false; }
}
// True when a silent backup should be tried now (also backs off for 30 minutes after a failed try).
export function due() {
  if (!enabled()) return false;
  const now = Date.now();
  return now - +pref("gdat", "0") >= +pref("gdfreq", "1") * 864e5 && now - +pref("gdtry", "0") >= 30 * 60e3;
}
export async function enable(password, type) {
  await authorize(true); // account choice and permission
  localStorage.setItem(KEY, await makeSavedKey(password));
  setPref("gd", "1"); setPref("gdat", "0"); setPref("gdtry", "0"); setPref("gderr", "");
  try { await backupNow(type); } catch (e) { disable(); throw e; }
}
export function disable() { try { localStorage.removeItem(KEY); } catch {} setPref("gd", "0"); }
export async function removeRemote() {
  const token = await authorize(true), f = await find(token);
  if (f) await gfetch(token, `${API}/drive/v3/files/${f.id}`, { method: "DELETE" });
  setPref("gdat", "0");
}
// For restore on a new phone: the sealed text of the latest backup.
export async function fetchBackup() {
  const token = await authorize(true), f = await find(token);
  if (!f) throw new Error("No BlinQ backup found in this Google account");
  return (await gfetch(token, `${API}/drive/v3/files/${f.id}?alt=media`)).text();
}
