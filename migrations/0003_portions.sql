-- Porsiyon seçenekleri (ör. Yarım / 1 / 1,5 porsiyon).
-- JSON dizi: [{"name":"1 Porsiyon","price":45000}, ...]  (fiyatlar kuruş)
-- Boş dizi '[]' = porsiyon tanımlı değil → ürün tek fiyatla (price_kurus) gösterilir.
ALTER TABLE products ADD COLUMN portions TEXT NOT NULL DEFAULT '[]';
