// Account type screens, backup and restore.
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { seal, unseal, collect, apply } from "./backup.js";
import { pref, setPref, setMyName } from "./data.js";

const $ = (i) => document.getElementById(i);
let onBack = null;
export const accountType = () => (pref("acct", "private") === "permanent" ? "permanent" : "private");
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

// First run only: resolves once the user has chosen. Returns "new-permanent" when a first backup is still needed.
export function onboarding() {
  return new Promise((done) => {
    const home = () => {
      screen(`<h2>Welcome to BlinQ</h2><input id="nm" maxlength="30" placeholder="Your name">
<button class="obc" id="priv"><b>Private account</b><span>Nothing to set up. If you reinstall, everything is erased.</span></button>
<button class="obc" id="perm"><b>Permanent account</b><span>Keep your ID and contacts after a reinstall, using a backup file and password.</span></button>
<button id="res" class="alt">Restore from backup</button>`, null);
      const pick = (type) => { setMyName($("nm").value.trim()); setPref("acct", "private"); close(); done(type === "permanent" ? "new-permanent" : "private"); };
      $("priv").onclick = () => pick("private"); $("perm").onclick = () => pick("permanent");
      $("res").onclick = () => restoreScreen(home, () => done("restored"));
    };
    home();
  });
}
