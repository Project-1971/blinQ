-- Additive only. Contacts, groups, broadcasts, block list and settings, encrypted on the phone.
CREATE TABLE IF NOT EXISTS sync (user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL);
