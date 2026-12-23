-- Ürün görseli (tek görsel). Görsel dosyaları R2'de tutulur:
--   p/<image_key>/thumb.jpg    400 × 280   (menü listesi)
--   p/<image_key>/display.jpg  1200 × 840  (büyütülmüş görünüm)
--   p/<image_key>/full.jpg     2000 × 1400 (Trendyol Go / Yemeksepeti için)
-- Boş metin = görsel yok.
ALTER TABLE products ADD COLUMN image_key TEXT NOT NULL DEFAULT '';
