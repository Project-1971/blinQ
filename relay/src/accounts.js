// Username accounts. The server only sees login proofs and data encrypted on the phone.
const USER = /^[a-z0-9_]{3,20}$/, ID = /^[A-Za-z0-9_-]{43}$/, B64 = /^[A-Za-z0-9+/=]+$/;
const MAX_VAULT = 200 * 1024, MAX_SYNC = 1024 * 1024;
const text = (s) => new TextEncoder().encode(s);
const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", text(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (s, max) => typeof s === "string" && s.length > 0 && s.length <= max && B64.test(s);
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const err = (status, error) => reply(status, { error });

async function pepper(db) {
  const v = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  await db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('pepper', ?)").bind(v).run();
  return (await db.prepare("SELECT v FROM meta WHERE k = 'pepper'").first()).v;
}
// Fixed window counter. Returns false once the limit is passed.
async function allow(db, key, max, ms) {
  const now = Date.now();
  await db.prepare("DELETE FROM attempts WHERE reset < ?").bind(now).run();
  const r = await db.prepare("INSERT INTO attempts (k, n, reset) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n").bind(key, now + ms).first();
  return r.n <= max;
}
const LIMITS = { prelogin: 30, register: 5, login: 10, recover: 10, password: 10, delete: 5, pull: 200, push: 200 };

// Owner actions carry a signature made with the account's identity key.
async function signed(body, action, verify) {
  let p; try { p = JSON.parse(body.payload); } catch { return null; }
  if (p.action !== action || !ID.test(p.userId || "") || !Number.isInteger(p.ts) || Math.abs(Date.now() - p.ts) > 300000) return null;
  return (await verify(p.userId, String(body.sig), text("blinq-acct-v1:" + body.payload))) ? p : null;
}

export async function accounts(req, env, action, verify) {
  if (req.method !== "POST" || !LIMITS[action]) return err(404, "not found");
  const db = env.DB; if (!db) return err(503, "Accounts are not set up on the server");
  const raw = await req.text(); if (raw.length > (action === "push" ? MAX_SYNC + 8192 : MAX_VAULT + 4096)) return err(413, "Too large");
  let body; try { body = JSON.parse(raw); } catch { return err(400, "Bad request"); }
  const salted = await pepper(db);
  const ip = await hex(salted + (req.headers.get("cf-connecting-ip") || "?"));
  const hour = 3600000;
  if (!(await allow(db, `${action}:ip:${ip}`, LIMITS[action], action === "register" ? hour : hour / 4))) return err(429, "Too many attempts. Try again later.");
  const u = String(body.u || "").toLowerCase();

  if (action === "prelogin" || action === "login" || action === "recover") {
    if (!USER.test(u)) return err(400, "Bad username");
    const row = await db.prepare("SELECT * FROM accounts WHERE username = ?").bind(u).first();
    // Unknown names get a stable made-up salt, so this call does not reveal who exists.
    if (action === "prelogin") return reply(200, { salt: row ? row.salt : btoa((await hex(salted + u)).slice(0, 16)) });
    if (!(await allow(db, `${action}:user:${u}`, 30, hour))) return err(429, "Too many attempts. Try again later.");
    const column = action === "login" ? "pw_hash" : "rec_hash";
    if (!row || row[column] !== (await hex(String(body.proof)))) return err(401, action === "login" ? "Wrong username or password" : "Wrong username or recovery key");
    return reply(200, { userId: row.user_id, vault: row.vault, wrap: action === "login" ? row.wrap_pw : row.wrap_rec });
  }

  const p = await signed(body, action, verify);
  if (!p) return err(401, "Signature check failed. Check the phone's date and time.");

  if (action === "register") {
    const name = String(p.u || "").toLowerCase();
    if (!USER.test(name)) return err(400, "Use 3-20 letters, numbers or _");
    if (!b64(p.salt, 64) || !b64(p.proof, 64) || !b64(p.recProof, 64) || !b64(p.vault, MAX_VAULT) || !b64(p.wrapPw, 200) || !b64(p.wrapRec, 200)) return err(400, "Bad request");
    if (await db.prepare("SELECT 1 FROM released WHERE username = ? AND until > ?").bind(name, Date.now()).first()) return err(409, "That username is not available yet");
    try {
      await db.prepare("INSERT INTO accounts (username, user_id, salt, pw_hash, rec_hash, vault, wrap_pw, wrap_rec, updated) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(name, p.userId, p.salt, await hex(p.proof), await hex(p.recProof), p.vault, p.wrapPw, p.wrapRec, p.ts).run();
    } catch (e) {
      if (!/UNIQUE|PRIMARY/i.test(String(e.message))) throw e;
      return err(409, /user_id/.test(String(e.message)) ? "This ID already has an account" : "Username already taken");
    }
    return reply(201, { u: name });
  }

  const row = await db.prepare("SELECT username, updated FROM accounts WHERE user_id = ?").bind(p.userId).first();
  if (!row) return err(404, "No account for this ID");
  if (action === "pull") {
    const s = await db.prepare("SELECT version, data FROM sync WHERE user_id = ?").bind(p.userId).first();
    return reply(200, { version: s?.version || 0, data: s?.data || null });
  }
  if (action === "push") {
    if (!b64(p.data, MAX_SYNC) || !Number.isInteger(p.base) || p.base < 0) return err(400, "Bad request");
    // Compare-and-swap on the version, so an out-of-date phone cannot overwrite newer data.
    const done = p.base === 0
      ? await db.prepare("INSERT INTO sync (user_id, version, data) VALUES (?, 1, ?) ON CONFLICT(user_id) DO NOTHING RETURNING version").bind(p.userId, p.data).first()
      : await db.prepare("UPDATE sync SET version = version + 1, data = ? WHERE user_id = ? AND version = ? RETURNING version").bind(p.data, p.userId, p.base).first();
    return done ? reply(200, { version: done.version }) : err(409, "Changed elsewhere");
  }
  if (p.ts <= row.updated) return err(409, "Old request");
  if (action === "password") {
    if (!b64(p.salt, 64) || !b64(p.proof, 64) || !b64(p.wrapPw, 200)) return err(400, "Bad request");
    await db.prepare("UPDATE accounts SET salt = ?, pw_hash = ?, wrap_pw = ?, updated = ? WHERE user_id = ?").bind(p.salt, await hex(p.proof), p.wrapPw, p.ts, p.userId).run();
    return reply(200, { u: row.username });
  }
  const days = Number(env.USERNAME_COOLING_DAYS ?? 30);
  await db.prepare("INSERT OR REPLACE INTO released (username, until) VALUES (?, ?)").bind(row.username, Date.now() + days * 86400000).run();
  await db.prepare("DELETE FROM accounts WHERE user_id = ?").bind(p.userId).run();
  await db.prepare("DELETE FROM sync WHERE user_id = ?").bind(p.userId).run();
  if (env.MAILBOX) await env.MAILBOX.get(env.MAILBOX.idFromName(p.userId)).fetch("https://mailbox/purge", { method: "POST", headers: { "x-route": "purge" } });
  return reply(200, {});
}
