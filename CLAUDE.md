# BlinQ: Master Memory File

Read this before changing anything. Snapshot: commit `26b6ac7` (2026-12-04), app version `0.13.0`.
Everything here comes from reading the code. Nothing was built or run.

## 1. What it is
- Private 1-to-1, group and broadcast messenger. WhatsApp-style UI.
- The relay carries encrypted content only. Stated goal: free to run (Cloudflare and GitHub free tiers).
- Name `BlinQ` (older: "Mess"). App ID `app.blinq.messenger`. Repo: `Project-1971/blinQ`.
- Platforms: Android APK and unsigned iOS IPA (sideloaded).
- License constraint (README): the Signal library is GPL-3.0, so keep the code public.

## 2. Stack
- App: plain JavaScript + Vite 5 + Capacitor 6. No framework, no TypeScript, no tests, no lockfile.
- Crypto: `@privacyresearch/libsignal-protocol-typescript` 0.0.16, `libsodium-wrappers` 0.7.13.
- QR: `qrcode`, `jsqr`. Biometrics: `@aparajita/capacitor-biometric-auth`.
- Relay: Cloudflare Worker `mess-relay` + SQLite Durable Object `Mailbox`.

## 3. Files
| Path | Role |
|---|---|
| `app/index.html` | All markup and CSS |
| `app/src/main.js` | Almost all app logic and UI (about 1,050 lines) |
| `app/src/signal.js` | Signal store, sessions, encrypt/decrypt, safety code |
| `app/src/identity.js` | Ed25519 identity; user ID = public key (43 chars, base64url) |
| `app/src/relay.js` | WebSocket connect, auth, ack, 3 s reconnect |
| `app/src/data.js` | Contacts, messages, preferences in localStorage |
| `app/src/media.js` | IndexedDB `blinq-media` for photos, files, voice |
| `app/src/chat-keyboard-fix.js` | Keyboard and composer layout fix |
| `app/assets/` | Icon and splash sources |
| `relay/src/index.js` | Whole server |
| `.github/workflows/` | `android`, `ios`, `relay`, `verify-secrets` |

`app/android` and `app/ios` are not committed. CI generates them on every build, so native changes
(permissions, `MainActivity.java`, icons, signing) must be made in the workflow files.

## 4. Protocol
**Relay routes** (`<id>` = recipient or owner ID)
- `GET /ws/<id>`: server sends `challenge`; client signs `mess-auth-v1:<c>` with Ed25519; server sends `ready` and the queue.
- `POST /send/<id>`: unauthenticated. Body is base64 of `{f, t, b}` (sender ID, Signal type, ciphertext). Returns 202.
- `GET /prekeys/<id>`: public prekey bundle.
- WebSocket client messages: `auth`, `ack {ids}`, `prekeys {b}`, `push {tok}`.

**Limits:** 64 KB per request, 1000 queued per mailbox, 30-day TTL, push at most once per 45 s
(also after 8 s if a connected client has not acked).

**Encrypted payload kinds (`k`)**
| k | Meaning |
|---|---|
| `m` | Text (default when `k` is absent) |
| `re` | Reaction |
| `del` | Delete for everyone |
| `dis` | Disappearing timer: 0, 3600, 86400, 604800 s |
| `pf` | Profile (name, about, photo) |
| `mc` | Media chunk; `dt` = img (default), doc, voice |
| `cc` | Contact card |
| `gu` | Group state (name, members, admins, version) |
| `gl` | Leave group |

**Contact QR:** `{v:1, id, ik, n}`. The `ik` in the QR must match the relay's bundle.

## 5. Features and their limits
- Chats: reply, react, forward (max 5 chats), star, select, delete, search, pin, archive, mute, drafts, unread, themes.
- Media: photos resized to 1280 px; documents up to 700 KB; voice up to 75 s as custom 16 kHz IMA ADPCM.
- Chunking: 24,000 base64 chars per chunk, receiver accepts at most 40.
- Groups: max 10 members, client-side fan-out, no server state. ID = `g` + 16 chars. Admin is the creator.
- Broadcasts: ID = `b` + 16 chars; recipients get an ordinary 1-to-1 message.
- Security: PIN (PBKDF2, 200k iterations), biometric, auto-lock, wipe after 10 wrong PINs on the lock screen,
  safety code, key-change warning, Android `FLAG_SECURE`.
- Push: Android only (FCM). The text is always "New message".

## 6. Storage keys
- `mess.identity.v1`: Ed25519 keypair
- `blinq.d.c`: contacts and groups; `blinq.d.m.<id>`: messages
- `blinq.p.<key>`: preferences; `blinq.name`: own name
- `blinq.ikp`, `rid`, `spk.*`, `pk.*`, `ik.*`, `ses.*`: Signal state
- IndexedDB `blinq-media`/`kv`: `m:<mid>` media, `c:<from>:<id>:<n>` partial chunks

Changing any key or format needs a migration, or users lose their identity and chats.

## 7. Build and deploy
| Workflow | Trigger | Output |
|---|---|---|
| Deploy relay | manual, or push to `main` touching `relay/**` | Worker |
| Android APK | manual, or tag `v*` | artifact `blinq-android-apk` (release if keystore set, else debug) |
| iOS unsigned IPA | manual | artifact `mess-ios-ipa`, runner `macos-15-intel` |
| Secret Verification | manual | checks signing and Firebase secrets |

- Variable: `RELAY_URL` (fallback `http://localhost:8787`).
- Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `FCM_SERVICE_ACCOUNT_JSON`,
  `GOOGLE_SERVICES_JSON_BASE64`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
- Order after relay changes: deploy relay, then build the APK.
- Android `versionCode` = workflow run number.
- Local web dev: `cd app && npm install && npm run dev`. Relay: `cd relay && npm install && npm run dev`.

## 8. Conventions
- Dense one-line functions; `$()` for element lookup; UI built with template strings and `innerHTML`.
- Escape all peer-supplied data with `esc()`, including attribute values (see 9.1).
- Run Signal ratchet operations through the `run()` queue.
- `tx(id, obj)` handles both single contacts and groups; `tx1` is one recipient.
- UI is English only. `t()`, `tr()`, `lang()` are leftover stubs.
- Some handlers are reassigned later in `main.js` (`$("snd").onclick`, `$("vw").onclick`,
  `$("msgs").onclick`); the last assignment wins.
- `README.md` and `CHANGELOG.md` are written in Bangla. Add a changelog entry per version.

## 9. Known issues
### Found in this review (not tested)
1. **Script injection, fix first.** The sender-chosen message ID `p.i` is stored as `m.i` (or inside `mid`)
   and put into `innerHTML` attributes (`data-i`, `data-mid`) without `esc()` or format validation.
   A malicious sender could run script in the app and read keys and chats from localStorage.
   Fix: validate IDs (and sender ID `f`) on receipt, escape on render, add a Content Security Policy.
2. Incoming messages are acked even when decryption or handling fails, so they are lost.
3. `flushQ` stops at the first failed send, so one bad recipient can block every queued text.
4. README is outdated: header says v0.2.0 and it mentions a self-test button the UI does not have.

### Documented limits (README, some notes may be old)
- Keys and chats are not encrypted at rest; the PIN only locks the UI.
- No one-time prekeys (signed prekey only).
- The relay can see who messages whom. Anyone with an ID can fill that mailbox.
- Only text queues offline; media sends fail.
- Single tick only; no delivered or read receipts.
- Muted chats still get push. No iOS push.
- Groups lack disappearing messages, profile photos and safety codes.
- If the group creator leaves, nobody can manage the group.
- Several release notes say the code had not been run.

## 10. Keeping this file current
Update it when the version, protocol, storage keys, workflows or known issues change.
