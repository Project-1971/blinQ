import { DurableObject } from "cloudflare:workers";
import { accounts } from "./accounts.js";

const MAX_MSG = 64 * 1024;          // এক মেসেজের সর্বোচ্চ আকার
const MAX_QUEUE = 1000;             // অফলাইন কিউয়ে সর্বোচ্চ মেসেজ
const TTL_MS = 30 * 24 * 3600e3;    // ৩০ দিন পর মুছে যায়
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
};
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const b64u = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// ID = Ed25519 পাবলিক কী (৩২ বাইট, base64url)। সই যাচাই করে মালিক প্রমাণ।
async function verify(id, sigB64, msg) {
  try {
    const pub = unb64u(id), sig = unb64u(sigB64);
    for (const a of [{ name: "Ed25519" }, { name: "NODE-ED25519", namedCurve: "NODE-ED25519" }]) {
      try {
        const k = await crypto.subtle.importKey("raw", pub, a, false, ["verify"]);
        return await crypto.subtle.verify(a.name, k, sig, msg);
      } catch {}
    }
  } catch {}
  return false;
}

const b64urlStr = (s) => b64u(new TextEncoder().encode(s));
// Firebase (FCM HTTP v1) অ্যাক্সেস টোকেন: সার্ভিস-অ্যাকাউন্ট কী দিয়ে JWT সই করে নেওয়া, ক্যাশ রাখা
async function fcmAccessToken(env, store) {
  const hit = await store.get("fcmat"); if (hit && hit.exp > Date.now() + 60000) return hit.t;
  const sa = JSON.parse(env.FCM_SA), now = Math.floor(Date.now() / 1000);
  const head = b64urlStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const pay = b64urlStr(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + pay)));
  const res = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + head + "." + pay + "." + b64u(sig) });
  const j = await res.json(); if (!j.access_token) throw new Error("fcm auth failed");
  await store.put("fcmat", { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }); return j.access_token;
}
// মেসেজের কিছু না পাঠিয়ে শুধু "নতুন মেসেজ" সংকেত; প্রতি ৫ সেকেন্ডে সর্বোচ্চ একটা, মাঝেরটা পরে পাঠানো হয়
const PUSH_GAP = 5000;
async function alarmBy(store, at) { const cur = await store.getAlarm(); if (!cur || cur > at) await store.setAlarm(at); }
async function pushNotify(env, store) {
  const tok = await store.get("push"); if (!tok) return;
  const last = (await store.get("pushAt")) || 0;
  if (Date.now() - last < PUSH_GAP) { await store.put("pend", true); await alarmBy(store, last + PUSH_GAP); return; }
  await store.put("pushAt", Date.now());
  await store.delete("pend");
  const sa = JSON.parse(env.FCM_SA), at = await fcmAccessToken(env, store);
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, { method: "POST", headers: { authorization: "Bearer " + at, "content-type": "application/json" }, body: JSON.stringify({ message: { token: tok, notification: { title: "BlinQ", body: "New message" }, android: { priority: "HIGH", notification: { channel_id: "messages", tag: "blinq" } } } }) });
  if (res.status === 404 || res.status === 400) { if (/UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(await res.text())) await store.delete("push"); }
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const acct = new URL(req.url).pathname.match(/^\/acct\/([a-z]+)$/);
    if (acct) {
      let res;
      try { res = await accounts(req, env, acct[1], verify); }
      catch { res = new Response(JSON.stringify({ error: "Server error" }), { status: 500 }); }
      for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
      return res;
    }
    if (new URL(req.url).pathname === "/caps") return new Response(JSON.stringify({ eph: 1 }), { headers: { ...CORS, "content-type": "application/json" } }); // v0.21.0: this relay has the live-only lane
    const m = new URL(req.url).pathname.match(/^\/(ws|send|prekeys)\/([A-Za-z0-9_-]{43})$/);
    if (!m) return new Response("not found", { status: 404, headers: CORS });
    const h = new Headers(req.headers);
    h.set("x-route", m[1]);
    h.set("x-mailbox", m[2]);
    const res = await env.MAILBOX.get(env.MAILBOX.idFromName(m[2])).fetch(new Request(req, { headers: h }));
    if (res.status === 101) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
    return out;
  },
};

export class Mailbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, d TEXT NOT NULL)");
  }

  async fetch(req) {
    const route = req.headers.get("x-route"), id = req.headers.get("x-mailbox");
    const sql = this.ctx.storage.sql;

    if (route === "purge") { // account deletion; only the Worker itself can reach this route
      sql.exec("DELETE FROM msgs"); await this.ctx.storage.delete(["push", "prekeys", "pend"]);
      return new Response(null, { status: 204 });
    }

    if (route === "ws") {
      if (req.headers.get("upgrade") !== "websocket") return new Response("websocket required", { status: 426 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server); // Hibernation API: নিষ্ক্রিয় থাকলে কম্পিউট সময় খরচ হয় না
      const challenge = b64u(crypto.getRandomValues(new Uint8Array(32)));
      server.serializeAttachment({ id, challenge, authed: false });
      server.send(JSON.stringify({ t: "challenge", c: challenge }));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (route === "send" && req.method === "POST") {
      const d = await req.text();
      if (!d || d.length > MAX_MSG) return new Response("bad size", { status: 413 });
      if (new URL(req.url).searchParams.get("e") === "1") { // live-only lane (Last seen): handed to a phone that is open right now, never stored, never pushed
        if (d.length > 2048) return new Response("bad size", { status: 413 });
        for (const ws of this.ctx.getWebSockets()) { const a = ws.deserializeAttachment(); if (a?.authed && !a.bg) ws.send(JSON.stringify({ t: "msg", id: 0, e: 1, d })); }
        return new Response(null, { status: 202 });
      }
      sql.exec("DELETE FROM msgs WHERE ts < ?", Date.now() - TTL_MS);
      if (sql.exec("SELECT COUNT(*) AS n FROM msgs").one().n >= MAX_QUEUE) return new Response("mailbox full", { status: 429 });
      const mid = sql.exec("INSERT INTO msgs (ts, d) VALUES (?, ?) RETURNING id", Date.now(), d).one().id;
      let live = false;
      for (const ws of this.ctx.getWebSockets()) {
        const a = ws.deserializeAttachment();
        if (a?.authed) { ws.send(JSON.stringify({ t: "msg", id: mid, d })); if (!a.bg) live = true; } // ব্যাকগ্রাউন্ডের অ্যাপকে "খোলা" ধরা হয় না
      }
      if (this.env.FCM_SA) {
        if (!live) this.ctx.waitUntil(pushNotify(this.env, this.ctx.storage).catch(() => {}));
        else await alarmBy(this.ctx.storage, Date.now() + 8000); // সংযোগ আছে মনে হলেও ৮ সেকেন্ডে ack না এলে পুশ
      }
      return new Response(null, { status: 202 });
    }

    if (route === "prekeys" && req.method === "GET") {
      const p = await this.ctx.storage.get("prekeys");
      return p ? new Response(p, { headers: { "content-type": "text/plain" } }) : new Response("none", { status: 404 });
    }
    return new Response("method not allowed", { status: 405 });
  }

  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return ws.close(1003, "bad json"); }
    const a = ws.deserializeAttachment();
    const sql = this.ctx.storage.sql;

    if (m.t === "auth" && !a.authed) {
      const ok = await verify(a.id, String(m.sig), new TextEncoder().encode("mess-auth-v1:" + a.challenge));
      if (!ok) return ws.close(4401, "auth failed");
      ws.serializeAttachment({ ...a, authed: true });
      ws.send(JSON.stringify({ t: "ready" }));
      for (const r of sql.exec("SELECT id, d FROM msgs ORDER BY id").toArray()) ws.send(JSON.stringify({ t: "msg", id: r.id, d: r.d }));
      return;
    }
    if (!a.authed) return ws.close(4401, "auth first");

    if (m.t === "ack" && Array.isArray(m.ids)) {
      for (const i of m.ids.slice(0, 100)) sql.exec("DELETE FROM msgs WHERE id = ?", Number(i)); // ডেলিভারির পর মুছে ফেলা
    } else if (m.t === "bg") {
      ws.serializeAttachment({ ...a, bg: !!m.v });
      if (!m.v) await this.ctx.storage.delete("pend");
    } else if (m.t === "prekeys" && typeof m.b === "string" && m.b.length <= 16384) {
      await this.ctx.storage.put("prekeys", m.b);
    } else if (m.t === "push" && typeof m.tok === "string" && m.tok.length <= 4096) {
      if (m.tok) await this.ctx.storage.put("push", m.tok); else await this.ctx.storage.delete("push");
    }
  }

  async alarm() {
    if (this.env.FCM_SA && ((await this.ctx.storage.get("pend")) || this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM msgs").one().n > 0)) await pushNotify(this.env, this.ctx.storage).catch(() => {});
  }

  webSocketClose(ws) { try { ws.close(1000); } catch {} }
}
