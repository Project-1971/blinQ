// Account type screens, backup and restore.
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { seal, unseal, collect, apply } from "./backup.js";
import { pref, setPref, setMyName } from "./data.js";
import { register, login, recover, changePassword, deleteAccount, newRecoveryKey, unlockSync } from "./cloud.js";
import { syncNow, forgetSync } from "./sync.js";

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

function restoreScreen(back, done) {
  screen(`<h2>Restore from backup</h2><input id="bf" type="file"><input id="p1" type="password" placeholder="Backup password">
<small>Use this ID on one phone only. Remove BlinQ from the old phone.</small>
<button id="go">Restore</button><button id="obx" class="alt">Back</button><small id="oberr"></small>`, back);
  $("go").onclick = async () => {
    const f = $("bf").files[0]; if (!f) return fail(new Error("Choose the backup file"));
    $("go").disabled = true; $("oberr").textContent = "Opening…";
    try { await apply(await unseal(await f.text(), $("p1").value)); close(); done(); } catch (e) { $("go").disabled = false; fail(e); }
  };
}

const userField = `<input id="un" placeholder="Username (a-z, 0-9, _)" maxlength="20" autocapitalize="none" autocorrect="off" autocomplete="username">`;
const passField = (id, hint) => `<input id="${id}" type="password" placeholder="${hint}">`;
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

export function signupScreen(me, done) {
  const leave = (ok) => { close(); done?.(ok); };
  screen(`<h2>Create permanent account</h2><p>Your ID stays the same.</p>${userField}${passField("p1", "Password (8+ characters)")}${passField("p2", "Type the password again")}
<button id="go">Next</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, () => leave(false));
  $("go").onclick = act(async () => {
    const u = name(), p = newPassword(), key = newRecoveryKey();
    if (!/^[a-z0-9_]{3,20}$/.test(u)) throw new Error("Use 3-20 letters, numbers or _");
    screen(`<h2>Your recovery key</h2><p>Write it on paper. It is the only way back if you forget the password. It is shown once.</p>
<h3 style="user-select:text;-webkit-user-select:text;word-break:break-word">${key}</h3><label><input id="ok" type="checkbox"> I have written it down</label>
<button id="go">Create account</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, () => leave(false));
    $("go").onclick = act(async () => {
      if (!$("ok").checked) throw new Error("Write the key down first");
      setPref("user", await register(me, u, p, key));
      syncNow(me).catch(() => {}); // retried in the background if it fails
      leave(true);
    });
  });
}

function signInScreen(back, done) {
  screen(`<h2>Sign in</h2>${userField}${passField("p1", "Password")}<small>Use one phone only. Remove BlinQ from the old phone. Contacts, groups and settings come back. Old chats do not.</small>
<button id="go">Sign in</button><button id="fg" class="alt">Forgot password</button><button id="obx" class="alt">Back</button><small id="oberr"></small>`, back);
  const finish = async (r, u) => {
    await apply(r.data); r.keep(); setPref("user", u);
    await syncNow(r.me, "signin"); // on failure the error shows and Sign in can be tapped again
    close(); done();
  };
  $("go").onclick = act(async () => { const u = name(); await finish(await login(u, $("p1").value), u); });
  $("fg").onclick = () => {
    screen(`<h2>Use recovery key</h2>${userField}<input id="rk" placeholder="Recovery key" autocapitalize="characters" autocorrect="off">${passField("p1", "New password (8+ characters)")}${passField("p2", "Type it again")}
<button id="go">Recover</button><button id="obx" class="alt">Back</button><small id="oberr"></small>`, () => signInScreen(back, done));
    $("go").onclick = act(async () => { const u = name(), p = newPassword(); await finish(await recover(u, $("rk").value, p), u); });
  };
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
  screen(`<h2>Contact sync</h2><p>Keeps an encrypted copy of contacts, groups, broadcast lists, block list and settings on the server. Messages are never included.</p>${passField("p1", "Account password")}
<button id="go">Sync on this phone</button><button id="obx" class="alt">Cancel</button><small id="oberr"></small>`, leave);
  $("go").onclick = act(async () => { await unlockSync(me, username(), $("p1").value); await syncNow(me, "enable"); leave(); });
}

// First run only: resolves once the user has chosen. Returns "new-permanent" when a first backup is still needed.
export function onboarding() {
  return new Promise((done) => {
    const home = () => {
      screen(`<h2>Welcome to BlinQ</h2><input id="nm" maxlength="30" placeholder="Your name">
<button class="obc" id="priv"><b>Private account</b><span>Nothing to set up. If you reinstall, everything is erased.</span></button>
<button class="obc" id="perm"><b>Permanent account</b><span>Username and password. Keeps your ID after a reinstall.</span></button>
<button id="si" class="alt">Sign in</button>
<button id="res" class="alt">Restore from backup</button>`, null);
      const pick = (type) => { setMyName($("nm").value.trim()); setPref("acct", "private"); close(); done(type === "permanent" ? "new-permanent" : "private"); };
      $("priv").onclick = () => pick("private"); $("perm").onclick = () => pick("permanent");
      $("si").onclick = () => signInScreen(home, () => done("signed-in"));
      $("res").onclick = () => restoreScreen(home, () => done("restored"));
    };
    home();
  });
}
