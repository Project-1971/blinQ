// Username account client. Password and recovery key never leave the phone.
import sodium from "libsodium-wrappers";
import { RELAY } from "./relay.js";
import { collect } from "./backup.js";

const enc = new TextEncoder();
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const aes = (raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
export async function lockBox(key, bytes) {
  const iv = rand(12), c = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aes(key), bytes));
  const out = new Uint8Array(12 + c.length); out.set(iv); out.set(c, 12); return b64(out);
}
export const openBox = async (key, s) => { const u = unb64(s); return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: u.subarray(0, 12) }, await aes(key), u.subarray(12))); };

async function fromPassword(password, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: unb64(salt), iterations: 600000, hash: "SHA-256" }, base, 512));
  return { proof: b64(bits.slice(0, 32)), key: bits.slice(32) };
}
async function fromRecovery(code) {
  const base = await crypto.subtle.importKey("raw", enc.encode(code), "HKDF", false, ["deriveBits"]);
  const part = async (info) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", salt: enc.encode("blinq-recovery"), info: enc.encode(info), hash: "SHA-256" }, base, 256));
  return { proof: b64(await part("auth")), key: await part("wrap") };
}
const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 characters, no 0 O 1 I
export const newRecoveryKey = () => [...rand(32)].map((b) => ABC[b & 31]).join("").match(/.{4}/g).join("-");
const cleanKey = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

async function call(action, body) {
  let r;
  try { r = await fetch(`${RELAY}/acct/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); }
  catch { throw new Error("Cannot reach the server"); }
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(j.error || "Server error " + r.status), { status: r.status });
  return j;
}
export async function signedCall(action, me, data) {
  await sodium.ready;
  const payload = JSON.stringify({ action, userId: me.id, ts: Date.now(), ...data });
  const sig = sodium.to_base64(sodium.crypto_sign_detached("blinq-acct-v1:" + payload, me.sk), sodium.base64_variants.URLSAFE_NO_PADDING);
  return call(action, { payload, sig });
}
const keepKey = (vaultKey) => localStorage.setItem("blinq.vk", b64(vaultKey)); // needed for sync
async function passwordParts(password, vaultKey) {
  const salt = b64(rand(16)), k = await fromPassword(password, salt);
  return { salt, proof: k.proof, wrapPw: await lockBox(k.key, vaultKey) };
}

export async function register(me, username, password, recoveryKey) {
  // Identity and profile only. Contacts and groups come with encrypted sync (next phase).
  const data = await collect("permanent", false);
  data.contacts = {};
  for (const k of Object.keys(data.store)) if (k.startsWith("blinq.ik.")) delete data.store[k];
  const vaultKey = rand(32), rec = await fromRecovery(cleanKey(recoveryKey));
  const r = await signedCall("register", me, {
    u: username, ...(await passwordParts(password, vaultKey)),
    recProof: rec.proof, wrapRec: await lockBox(rec.key, vaultKey),
    vault: await lockBox(vaultKey, enc.encode(JSON.stringify(data))),
  });
  keepKey(vaultKey);
  return r.u;
}

async function open(res, key) {
  const vaultKey = await openBox(key, res.wrap);
  const data = JSON.parse(new TextDecoder().decode(await openBox(vaultKey, res.vault)));
  const id = JSON.parse(data.store["mess.identity.v1"]);
  if (id.pk !== res.userId) throw new Error("Account data does not match this ID");
  await sodium.ready;
  return { data, vaultKey, me: { id: id.pk, sk: sodium.from_base64(id.sk, sodium.base64_variants.URLSAFE_NO_PADDING) } };
}
export async function login(u, password) {
  const { salt } = await call("prelogin", { u });
  const k = await fromPassword(password, salt);
  const o = await open(await call("login", { u, proof: k.proof }), k.key);
  return { data: o.data, me: o.me, keep: () => keepKey(o.vaultKey) };
}
// Forgotten password: the recovery key opens the vault, then a new password is set.
export async function recover(u, recoveryKey, newPassword) {
  const k = await fromRecovery(cleanKey(recoveryKey));
  const o = await open(await call("recover", { u, proof: k.proof }), k.key);
  await signedCall("password", o.me, await passwordParts(newPassword, o.vaultKey));
  return { data: o.data, me: o.me, keep: () => keepKey(o.vaultKey) };
}
export async function changePassword(me, u, oldPassword, newPassword) {
  const { salt } = await call("prelogin", { u });
  const k = await fromPassword(oldPassword, salt);
  const o = await open(await call("login", { u, proof: k.proof }), k.key);
  await signedCall("password", me, await passwordParts(newPassword, o.vaultKey));
}
// For accounts created before sync existed, or to take sync back to this phone.
export async function unlockSync(me, u, password) {
  const { salt } = await call("prelogin", { u });
  const k = await fromPassword(password, salt);
  const o = await open(await call("login", { u, proof: k.proof }), k.key);
  if (o.me.id !== me.id) throw new Error("That account belongs to another ID");
  keepKey(o.vaultKey);
}
export const deleteAccount = (me) => signedCall("delete", me, {});
