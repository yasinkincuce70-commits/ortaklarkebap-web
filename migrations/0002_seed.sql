-- Başlangıç kategorileri ve ÖRNEK ürünler.
-- Fiyatlar örnektir; admin panelinden kendi fiyatlarınızla değiştirin.

INSERT INTO categories (id, name, sort_order) VALUES
  (1, 'Kebaplar',  1),
  (2, 'Dürümler',  2),
  (3, 'Izgaralar', 3),
  (4, 'Çorbalar',  4),
  (5, 'Salatalar', 5),
  (6, 'İçecekler', 6);

INSERT INTO products (category_id, name, description, price_kurus, sort_order) VALUES
  (1, 'Adana Kebap',      'Acılı zırh kıyması, közlenmiş domates ve biber, lavaş ile', 45000, 1),
  (1, 'Urfa Kebap',       'Acısız zırh kıyması, közlenmiş domates ve biber, lavaş ile', 45000, 2),
  (1, 'Beyti Sarma',      'Lavaşa sarılı kebap, yoğurt ve tereyağlı sos ile',          52000, 3),
  (1, 'İskender',         'Döner, tereyağı, domates sosu ve yoğurt ile',               56000, 4),
  (1, 'Ali Nazik',        'Közlenmiş patlıcanlı yoğurt üzerinde kuzu',                 54000, 5),
  (1, 'Patlıcan Kebap',   'Patlıcan ve kıyma dizisi, mevsiminde',                      56000, 6),

  (2, 'Adana Dürüm',      'Acılı, soğan ve sumak ile',                                 30000, 1),
  (2, 'Urfa Dürüm',       'Acısız, soğan ve sumak ile',                                30000, 2),
  (2, 'Tavuk Şiş Dürüm',  '',                                                          22000, 3),
  (2, 'Ciğer Dürüm',      'Kuzu ciğer, soğan ve maydanoz ile',                         32000, 4),

  (3, 'Kuzu Şiş',         '',                                                          58000, 1),
  (3, 'Tavuk Şiş',        '',                                                          38000, 2),
  (3, 'Kuzu Pirzola',     '',                                                          75000, 3),
  (3, 'Tavuk Kanat',      '',                                                          36000, 4),
  (3, 'Karışık Izgara',   'Adana, kuzu şiş, tavuk şiş ve pirzola',                     85000, 5),

  (4, 'Mercimek Çorbası', '',                                                          12000, 1),
  (4, 'Ezogelin Çorbası', '',                                                          12000, 2),
  (4, 'Kelle Paça',       '',                                                          22000, 3),

  (5, 'Çoban Salata',     '',                                                          12000, 1),
  (5, 'Gavurdağı Salata', 'Ceviz ve nar ekşisi ile',                                   16000, 2),
  (5, 'Acılı Ezme',       '',                                                           9000, 3),
  (5, 'Mevsim Salata',    '',                                                          11000, 4),

  (6, 'Ayran',            'Yayık ayranı',                                               5000, 1),
  (6, 'Şalgam',           'Acılı veya acısız',                                          6000, 2),
  (6, 'Kola',             '33 cl',                                                      7000, 3),
  (6, 'Maden Suyu',       '',                                                           4500, 4),
  (6, 'Su',               '50 cl',                                                      2500, 5),
  (6, 'Çay',              '',                                                           3000, 6);
