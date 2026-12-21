-- Ortaklar Kebap QR Menü – veritabanı şeması
-- Fiyatlar kuruş cinsinden tam sayı olarak saklanır (450,00 TL = 45000).

CREATE TABLE IF NOT EXISTS categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id  INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  name         TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  price_kurus  INTEGER NOT NULL CHECK (price_kurus >= 0),
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_sold_out  INTEGER NOT NULL DEFAULT 0 CHECK (is_sold_out IN (0, 1)),
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id, sort_order);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- Tek yetkili hesap (id her zaman 1). Şifre PBKDF2-SHA256 ile hashlenir.
CREATE TABLE IF NOT EXISTS admin (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash  TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Oturum belirteçlerinin yalnızca SHA-256 özeti saklanır.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT    PRIMARY KEY,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

-- Kaba kuvvet (brute-force) girişimlerini sınırlamak için.
CREATE TABLE IF NOT EXISTS login_attempts (
  ip            TEXT    NOT NULL,
  attempted_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(ip, attempted_at);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('restaurant_name', 'Ortaklar Kebap'),
  ('tagline',         'Ocakbaşı · Kebap · Izgara'),
  ('phone',           ''),
  ('address',         ''),
  ('hours',           ''),
  ('footer_note',     'Fiyatlarımıza KDV dahildir.'),
  ('show_sold_out',   '0'),
  ('menu_version',    '1');
