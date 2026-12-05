-- Additive only. No messages, contacts or unlocked keys are stored here.
CREATE TABLE IF NOT EXISTS accounts (
  username   TEXT PRIMARY KEY,          -- lowercase
  user_id    TEXT NOT NULL UNIQUE,      -- the existing BlinQ ID (public key)
  salt       TEXT NOT NULL,
  pw_hash    TEXT NOT NULL,             -- SHA-256 of a proof derived on the phone
  rec_hash   TEXT NOT NULL,
  vault      TEXT NOT NULL,             -- encrypted on the phone
  wrap_pw    TEXT NOT NULL,
  wrap_rec   TEXT NOT NULL,
  updated    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS released (username TEXT PRIMARY KEY, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attempts (k TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
