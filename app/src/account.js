// Account type screens, backup and restore.
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { seal, unseal, collect, apply } from "./backup.js";
import { pref, setPref, setMyName } from "./data.js";
import { register, login, recover, changePassword, deleteAccount, newRecoveryKey, unlockSync } from "./cloud.js";
import { syncNow, forgetSync, syncOn, syncInfo } from "./sync.js";
import * as gd from "./gdrive.js";

const $ = (i) => document.getElementById(i);
let onBack = null;
export const username = () => pref("user", "");
export const accountType = () => (username() || pref("acct", "private") === "permanent" ? "permanent" : "private");
export const lastBackup = () => { const t = +pref("lastbk", "0"); return t ? new Date(t).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : "Never"; };
export function accountBack() { if ($("ob").hidden) return false; onBack?.(); return true; }
const close = () => { $("ob").hidden = true; $("ob").innerHTML = ""; onBack = null; };
function screen(html, back) { const o = $("ob"); o.innerHTML = `<div class="obw">${html}</div>`; o.hidden = false; onBack = back; if (back && $("obx")) $("obx").onclick = back; }
const fail = (e) => ($("oberr").textContent = e.message || String(e));

async function saveFile(text) {
  const name = `blinq-backup-${new Date().toISOString().slice(0, 10)}.blinq`;
  if (Capacitor.isNativePlatform()) {
    let bin = ""; const u = new TextEncoder().encode(text); for (let i = 0; i < u.length; i += 8192) bin += String.fromCharCode(...u.subarray(i, i + 8192));
    const r = await Filesystem.writeFile({ path: name, data: btoa(bin), directory: Directory.Cache });
    await Share.share({ title: name, url: r.uri }); // Drive, Files (iCloud Drive) or any storage the user picks
  } else { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text])); a.download = name; a.click(); }
}

export function backupScreen(done, type = accountType()) {
  screen(`<h2>${type === "permanent" ? "Permanent account backup" : "Backup"}</h2>
<p>${type === "permanent" ? "This file brings back your ID and contacts after a reinstall." : "This file keeps contact names and chats. It does not bring back your ID."}</p>
<input id="p1" type="password" placeholder="Backup password (8+ characters)" autocomplete="new-password">
<input id="p2" type="password" placeholder="Type the password again" autocomplete="new-password">
<label><input id="wc" type="checkbox"> Include chats and media</label>
<small>If you forget this password, nobody can open the file.</small>
<button id="go">Create backup</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, () => { close(); done?.(false); });
  $("go").onclick = async () => {
    const p = $("p1").value;
    if (p.length < 8) return fail(new Error("Use at least 8 characters"));
    if (p !== $("p2").value) return fail(new Error("The passwords do not match"));
    $("go").disabled = true; $("oberr").textContent = "Encrypting…";
    try {
      // The type is stored only after the file has been handed over.
      await saveFile(await seal(await collect(type, $("wc").checked), p));
      setPref("acct", type); setPref("lastbk", Date.now());
      screen(`<h2>Check your backup</h2><p>Make sure the file is saved outside BlinQ (Google Drive, iCloud Drive or another folder). Without it, a reinstall cannot restore anything.</p><button id="go">I have saved it</button>`, () => {});
      $("go").onclick = () => { close(); done?.(true); };
    } catch (e) { $("go").disabled = false; fail(/cancel/i.test(String(e.message)) ? new Error("Backup was not saved") : e); }
  };
}

export function driveEnableScreen(done, type = accountType()) {
  const perm = type === "permanent";
  screen(`<h2>Google Drive backup</h2>
<p>Your data is encrypted on this phone with the password below, then saved in a hidden BlinQ folder of your own Google Drive. Google cannot read it. You need this password to restore.</p>
<p>${perm ? "This backup also holds your ID, so use a strong password." : "This is a Private account: only contact names and chats are saved, not your ID. Google will be able to see that you use BlinQ."}</p>
<input id="p1" type="password" placeholder="Backup password (8+ characters)" autocomplete="new-password">
<input id="p2" type="password" placeholder="Type the password again" autocomplete="new-password">
<small>If you forget this password, nobody can open the backup.</small>
<button id="go">Continue</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, () => { close(); done?.(false); });
  $("go").onclick = act(async () => {
    const p = $("p1").value;
    if (p.length < 8) throw new Error("Use at least 8 characters");
    if (p !== $("p2").value) throw new Error("The passwords do not match");
    $("oberr").textContent = "Choose your Google account and allow access…";
    await gd.enable(p, type);
    close(); done?.(true);
  });
}

const PRIVATE_RESTORE = "A Private backup does not bring back your old ID. You get a new ID, and your contacts must scan your QR code again.";

function restoreScreen(back, done) {
  screen(`<h2>Restore from backup</h2><input id="bf" type="file">${gd.available() ? '<button id="gdr" class="alt">Get backup from Google Drive</button>' : ""}<input id="p1" type="password" placeholder="Backup password">
<small>${PRIVATE_RESTORE} Use a Permanent ID on one phone only.</small>
<button id="go">Restore</button><button id="obx" class="alt">Back</button><small id="oberr"></small>`, back);
  // Read at once: Android can withdraw access to a picked file a little later.
  let text = null;
  if ($("gdr")) $("gdr").onclick = async () => {
    $("oberr").textContent = "Connecting to Google…";
    try { const raw = await gd.fetchBackup(); text = Promise.resolve(raw); $("oberr").textContent = "Backup found in Google Drive. Type its password and tap Restore."; } catch (e) { fail(e); }
  };
  $("bf").onchange = () => {
    const f = $("bf").files[0]; $("oberr").textContent = "";
    text = f ? f.text() : null;
    text?.catch(() => fail(new Error("Could not read this file. Copy it to Downloads and choose it from there.")));
  };
  $("go").onclick = async () => {
    if (!text) return fail(new Error("Choose the backup file"));
    $("go").disabled = true; $("oberr").textContent = "Opening…";
    try {
      const raw = await text.catch(() => { throw new Error("Could not read this file. Choose it again."); });
      const b = await unseal(raw, $("p1").value);
      const finish = async () => { await apply(b); close(); done(); };
      if (b.type === "permanent") return await finish();
      screen(`<h2>This is a Private backup</h2><p>${PRIVATE_RESTORE}</p><button id="go">Restore anyway</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, back);
      $("go").onclick = act(finish);
    } catch (e) { if ($("go")) $("go").disabled = false; fail(e); }
  };
}

const userField = `<input id="un" placeholder="Username (a-z, 0-9, _)" maxlength="20" autocapitalize="none" autocorrect="off" autocomplete="username">`;
const passField = (id, hint) => `<input id="${id}" type="password" placeholder="${hint}">`;
let pending = null; // details typed on "Create an account", used once the app has started
const name = () => $("un").value.trim().toLowerCase();
function newPassword() {
  const p = $("p1").value;
  if (p.length < 8) throw new Error("Use at least 8 characters");
  if (p !== $("p2").value) throw new Error("The passwords do not match");
  return p;
}
// Runs a button's work with a busy state and shows any error on the screen.
const act = (fn) => async () => {
  $("go").disabled = true; $("oberr").textContent = "Please wait…";
  try { await fn(); } catch (e) { if ($("go")) $("go").disabled = false; if ($("oberr")) fail(e); }
};

function checkNew() {
  const u = name(), p = newPassword();
  if (!/^[a-z0-9_]{3,20}$/.test(u)) throw new Error("Use 3-20 letters, numbers or _");
  return { u, p };
}

export function signupScreen(me, done) {
  const leave = (ok) => { close(); done?.(ok); };
  const form = (preset) => {
    screen(`<h2>Create permanent account</h2><p>Your ID stays the same.</p>${userField}${passField("p1", "Password (8+ characters)")}${passField("p2", "Type the password again")}
<button id="go">Next</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, () => leave(false));
    if (preset) $("un").value = preset;
    $("go").onclick = act(async () => { const { u, p } = checkNew(); showKey(u, p); });
  };
  const showKey = (u, p) => {
    const key = newRecoveryKey();
    screen(`<h2>Your recovery key</h2><p>Write it on paper. It is the only way back if you forget the password. It is shown once.</p>
<h3 style="user-select:text;-webkit-user-select:text;word-break:break-word">${key}</h3><label><input id="ok" type="checkbox"> I have written it down</label>
<button id="go">Create account</button><button id="bk" class="alt">Change username</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, () => leave(false));
    $("bk").onclick = () => form(u);
    $("go").onclick = act(async () => {
      if (!$("ok").checked) throw new Error("Write the key down first");
      setPref("user", await register(me, u, p, key));
      syncNow(me).catch(() => {}); // retried in the background if it fails
      leave(true);
    });
  };
  const first = pending; pending = null;
  first ? showKey(first.u, first.p) : form();
}

const EYE = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
const LOGO = new URL("../assets/icon-only.png", import.meta.url).href;

function loginScreen(done) {
  const home = () => loginScreen(done);
  screen(`<div class="lgh"><img src="${LOGO}" alt=""><h2>BlinQ</h2></div>${userField}
<div class="pw">${passField("p1", "Password")}<button id="eye" type="button" aria-label="Show password">${EYE}</button></div>
<button id="fg" class="lnk end">Forgot password?</button>
<button id="go" disabled>Log in</button><small id="oberr"></small>
<div class="or">New to BlinQ?</div>
<button class="obc" id="perm"><b>Create an account</b><span>Permanent: username and password. Keeps your ID after a reinstall.</span></button>
<button class="obc" id="priv"><b>Continue with Private account</b><span>Nothing to set up. If you reinstall, everything is erased.</span></button>
<button id="res" class="lnk">Restore from backup</button>`, null);
  $("ob").firstChild.classList.add("lg");
  const ready = () => ($("go").disabled = !($("un").value.trim() && $("p1").value));
  $("un").oninput = $("p1").oninput = ready;
  $("p1").onkeydown = (e) => { if (e.key === "Enter" && !$("go").disabled) $("go").click(); };
  $("eye").onclick = () => ($("p1").type = $("p1").type === "password" ? "text" : "password");
  const signedIn = () => done("signed-in");
  $("go").onclick = act(async () => { const u = name(); await finishSignIn(await login(u, $("p1").value), u, signedIn); });
  $("fg").onclick = () => recoverScreen(home, signedIn);
  $("perm").onclick = () => startScreen("permanent", home, done);
  $("priv").onclick = () => startScreen("private", home, done);
  $("res").onclick = () => restoreScreen(home, () => done("restored"));
}

function startScreen(type, back, done) {
  const perm = type === "permanent";
  screen(`<h2>${perm ? "Create an account" : "Private account"}</h2><p>${perm ? "Username and password. Keeps your ID after a reinstall." : "Nothing to set up. If you reinstall, everything is erased."}</p>
<input id="nm" maxlength="30" placeholder="Your name">${perm ? userField + passField("p1", "Password (8+ characters)") + passField("p2", "Type the password again") : ""}
<button id="go">${perm ? "Next" : "Continue"}</button><button id="obx" class="alt">Back</button><small id="oberr"></small>`, back);
  $("go").onclick = act(async () => {
    if (perm) pending = checkNew();
    setMyName($("nm").value.trim()); setPref("acct", "private"); close(); done(perm ? "new-permanent" : "private");
  });
}

async function finishSignIn(r, u, done) {
  await apply(r.data); r.keep(); setPref("user", u);
  await syncNow(r.me, "signin"); // on failure the error shows and the button can be tapped again
  close(); done();
}

function recoverScreen(back, done) {
  screen(`<h2>Use recovery key</h2>${userField}<input id="rk" placeholder="Recovery key" autocapitalize="characters" autocorrect="off">${passField("p1", "New password (8+ characters)")}${passField("p2", "Type it again")}
<button id="go">Recover</button><button id="obx" class="alt">Back</button><small id="oberr"></small>`, back);
  $("go").onclick = act(async () => { const u = name(), p = newPassword(); await finishSignIn(await recover(u, $("rk").value, p), u, done); });
}

export function passwordScreen(me, done) {
  const leave = () => { close(); done?.(); };
  screen(`<h2>Change password</h2>${passField("p0", "Current password")}${passField("p1", "New password (8+ characters)")}${passField("p2", "Type it again")}
<button id="go">Change</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, leave);
  $("go").onclick = act(async () => { await changePassword(me, username(), $("p0").value, newPassword()); leave(); });
}

export function deleteScreen(me, done) {
  const leave = () => { close(); done?.(); };
  screen(`<h2>Delete account</h2><p>Removes the username account from the server. Chats on this phone stay. Type your username to confirm.</p>${userField}
<button id="go">Delete account</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, leave);
  $("go").onclick = act(async () => {
    if (name() !== username()) throw new Error("The username does not match");
    await deleteAccount(me); forgetSync(); setPref("user", ""); setPref("acct", "private"); leave();
  });
}

export function syncScreen(me, done) {
  const leave = () => { close(); done?.(); };
  if (syncOn()) {
    screen(`<h2>Contact sync</h2><p>Keeps an encrypted copy of contacts, groups, broadcast lists, block list and settings on the server. Messages are never included.</p>
${syncInfo().map(([l, v]) => `<div class="kv"><span>${l}</span><b>${v.replace(/[<>&]/g, "")}</b></div>`).join("")}
<button id="go">Sync now</button><button id="obx" class="alt">Back</button><small id="oberr"></small>`, leave);
    $("go").onclick = act(async () => { await syncNow(me, "now"); syncScreen(me, done); });
    return;
  }
  screen(`<h2>Contact sync</h2><p>Keeps an encrypted copy of contacts, groups, broadcast lists, block list and settings on the server. Messages are never included.</p>${passField("p1", "Account password")}
<button id="go">Sync on this phone</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, leave);
  $("go").onclick = act(async () => { await unlockSync(me, username(), $("p1").value); await syncNow(me, "enable"); leave(); });
}

// First run only: resolves once the user has chosen. "new-permanent" means signupScreen should open next.
export function onboarding() {
  return new Promise(loginScreen);
}
