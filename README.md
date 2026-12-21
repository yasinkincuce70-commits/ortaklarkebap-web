# Ortaklar Kebap – QR Dijital Menü

Cloudflare Workers + D1 veritabanı üzerinde çalışan QR menü sistemi.

- **Müşteri menüsü:** `alanadiniz.com/` — üyelik yok, fotoğraf yok, mobil öncelikli, kategoriler arası hızlı geçiş.
- **Admin paneli:** `alanadiniz.com/admin` — şifreli giriş; ürün, kategori, fiyat, toplu fiyat, önizleme, ayarlar ve masalar için QR kod.
- Admin panelindeki her değişiklik D1 veritabanına kalıcı olarak kaydedilir. Açık olan müşteri ekranları sayfa yenilenmeden güncel fiyatları alır (30 saniyede bir ve ekrana her geri dönüldüğünde kontrol edilir).

---

## Proje yapısı

```
ortaklar-kebap-menu/
├── wrangler.jsonc           Cloudflare yapılandırması (Worker + D1 + statik dosyalar)
├── migrations/
│   ├── 0001_init.sql        Veritabanı tabloları
│   └── 0002_seed.sql        6 kategori + 28 örnek ürün (fiyatlar örnektir)
├── src/index.js             Backend API (menü, giriş, admin işlemleri, güvenlik)
├── public/                  Müşteri menüsü (index.html, menu.css, menu.js)
│   └── admin/               Admin paneli (index.html, admin.css, admin.js, qrcode.js)
└── scripts/test-api.mjs     Uçtan uca API testi (yalnızca yerelde)
```

### Veritabanı tabloları
| Tablo | İçerik |
|---|---|
| `categories` | Kategori adı ve sırası |
| `products` | Ad, açıklama, fiyat (kuruş), kategori, sıra, aktif/pasif, tükendi |
| `settings` | Restoran adı, alt başlık, telefon, adres, saatler, alt not, menü sürümü |
| `admin` | Yönetici şifresinin hash'i (PBKDF2-SHA256, 100.000 tur, rastgele tuz) |
| `sessions` | Oturum belirteçlerinin SHA-256 özeti ve bitiş zamanı |
| `login_attempts` | Hatalı giriş denemeleri (kaba kuvvet koruması) |

---

## Yayına alma (adım adım)

Gerekenler: bilgisayarınızda **Node.js 20+** ve Cloudflare hesabınız. Tüm komutlar proje klasöründe çalıştırılır.

### 1. Bağımlılıkları kurun ve Cloudflare'e giriş yapın
```bash
npm install
npx wrangler login
```
Tarayıcı açılır, Cloudflare hesabınıza izin verin.

### 2. D1 veritabanını oluşturun
```bash
npx wrangler d1 create ortaklar-kebap-db
```
Çıktıdaki `database_id` değerini kopyalayıp `wrangler.jsonc` içindeki `BURAYA_D1_DATABASE_ID_YAZIN` yerine yapıştırın.

### 3. Tabloları ve başlangıç verilerini yükleyin
```bash
npm run db:migrate:remote
```
Bu komut tabloları ve 6 kategori ile örnek ürünleri oluşturur. Örnek ürünleri istemezseniz bu komuttan önce `migrations/0002_seed.sql` dosyasındaki `INSERT INTO products` bölümünü silin (kategoriler kalsın).

### 4. Kurulum anahtarını tanımlayın
İlk yönetici şifresini yalnızca sizin belirleyebilmeniz için gizli bir kurulum anahtarı tanımlanır:
```bash
npx wrangler secret put SETUP_KEY
```
İstendiğinde uzun, tahmin edilemez bir metin yazın (ör. `ortaklar-kurulum-7Kq9xP2m`). Bu bir kez kullanılacak.

> Not: Bu komut Worker henüz yoksa onu oluşturmayı önerebilir; "evet" deyin.

### 5. Yayınlayın
```bash
npm run deploy
```
Çıktıda `https://ortaklar-kebap-menu.<hesabınız>.workers.dev` adresi görünür. Menü bu adreste hemen çalışır.

### 6. Yönetici şifresini belirleyin
`https://...workers.dev/admin` adresine gidin. İlk girişte **Kurulum anahtarı** (4. adımda yazdığınız) ve yeni şifrenizi (en az 8 karakter) girin. Bundan sonra panele yalnızca bu şifreyle girilir; kurulum ekranı bir daha açılmaz.

İsterseniz kurulumdan sonra anahtarı silebilirsiniz:
```bash
npx wrangler secret delete SETUP_KEY
```

---

## Alan adınızı bağlama

Alan adınız Cloudflare hesabınızda (aynı hesapta, DNS'i Cloudflare'de) olmalıdır.

**Seçenek A – Panelden (en kolay)**
1. Cloudflare panelinde **Workers & Pages → ortaklar-kebap-menu → Settings → Domains & Routes** bölümüne girin.
2. **Add → Custom domain** seçin.
3. Alan adınızı yazın: ana alan adı (`alanadiniz.com`) veya alt alan adı (`menu.alanadiniz.com`).
4. **Add domain** deyin. Cloudflare DNS kaydını ve SSL sertifikasını kendisi oluşturur; birkaç dakika içinde aktif olur.

> Seçtiğiniz adreste zaten bir DNS kaydı (ör. eski bir site) varsa Cloudflare uyarır; önce o kaydı silmeniz gerekir.

**Seçenek B – Yapılandırma dosyasından**
`wrangler.jsonc` dosyasının sonundaki `routes` satırlarının başındaki `//` işaretlerini kaldırın, `menu.alanadiniz.com` yerine kendi adresinizi yazın ve `npm run deploy` çalıştırın.

Alan adı bağlandıktan sonra:
- Menü: `https://alanadiniz.com/`
- Admin: `https://alanadiniz.com/admin`
- **QR kod:** Admin → Ayarlar → QR kod bölümü, panelin açık olduğu adres için QR üretir. Paneli **kendi alan adınızdan** açıp QR kodu oradan indirin (PNG baskı için uygundur). QR kodu workers.dev adresinden üretmeyin.

İsteğe bağlı: alan adı çalıştıktan sonra workers.dev adresini kapatmak için **Settings → Domains & Routes → workers.dev → Disable**.

---

## Admin paneli kullanımı

| Sekme | Ne yapılır |
|---|---|
| **Ürünler** | Üstteki formdan tek tıkla ürün ekleme (ad, fiyat, kategori, isteğe bağlı açıklama). Listede fiyatı kutuya yazıp Enter'a basınca kaydedilir. **Menüde** anahtarı ürünü aktif/pasif yapar; **Tükendi** anahtarı ürünü geçici olarak gizler, tekrar kapatınca geri gelir. ↑↓ ile sıralama, ✎ ile ad/açıklama/kategori düzenleme, ✕ ile silme (onay istenir). |
| **Kategoriler** | Ekleme, kutuya yazarak yeniden adlandırma, ↑↓ ile sıralama, silme (içindeki ürün sayısı belirtilerek onay istenir). |
| **Fiyatlar** | Tüm fiyatlar tek listede: birkaç fiyatı değiştirip alttaki **Kaydet** ile hepsini birden kaydedin. **Toplu güncelleme:** ürünleri (veya kategori başlığındaki kutuyla bütün kategoriyi) seçin, yüzde yazın (indirim için eksi), yuvarlama seçin (1 / 5 / 10 ₺) → yeni fiyatlar önizlenir → **Uygula**. |
| **Önizleme** | Müşterinin telefonda gördüğü menü. |
| **Ayarlar** | Restoran adı, alt başlık, telefon, adres, çalışma saatleri, menü alt notu; tükenen ürünleri gizlemek yerine "Tükendi" etiketiyle gösterme seçeneği; QR kod indirme; şifre değiştirme. |

**Şifreyi unutursanız:** Terminalden yönetici kaydını silin, ardından 4. ve 6. adımları tekrarlayın:
```bash
npx wrangler d1 execute ortaklar-kebap-db --remote --command "DELETE FROM admin; DELETE FROM sessions;"
```

---

## Güvenlik önlemleri

- **Şifre:** Düz metin hiçbir yerde saklanmaz; PBKDF2-SHA256 (100.000 tur, ürüne özel rastgele tuz) ile hashlenir. Karşılaştırma sabit zamanlıdır.
- **Oturum:** 7 gün geçerli, `HttpOnly; Secure; SameSite=Strict` çerez. Veritabanında belirtecin yalnızca SHA-256 özeti tutulur. Şifre değişince diğer cihazlardaki oturumlar kapanır.
- **Yetkilendirme:** `/api/admin/*` altındaki tüm değiştirme işlemleri oturum kontrolünden geçer; yetkisiz istek 401 alır.
- **Kaba kuvvet:** IP başına 15 dakikada 5 hatalı denemeden sonra giriş geçici olarak kilitlenir.
- **CSRF:** SameSite=Strict çereze ek olarak köken (Origin) kontrolü ve zorunlu JSON içerik türü.
- **SQL injection:** Tüm sorgular parametreli (`prepare().bind()`); kullanıcı girdisi asla SQL metnine eklenmez.
- **XSS:** Arayüz verileri yalnızca `textContent` ile basılır; sayfaya gömülen JSON kaçırılır; sıkı Content-Security-Policy (yalnızca kendi alan adından betik, satır içi betik yok).
- **Diğer:** `X-Frame-Options`, `nosniff`, HSTS, `Referrer-Policy`; admin sayfaları arama motorlarına kapalı (`noindex`, robots.txt).
- **Silme işlemleri:** Ürün ve kategori silmede onay penceresi; kategori silinirken içindeki ürün sayısı gösterilir.

---

## Yerelde çalıştırma ve test (isteğe bağlı)

```bash
npm install
echo "SETUP_KEY=yerel-test-anahtari-123" > .dev.vars
npm run db:migrate:local
npm run dev                       # http://localhost:8787 ve /admin
node scripts/test-api.mjs         # başka bir terminalde: 57 uçtan uca test
```
Test betiği yerel veritabanını değiştirir (şifre belirler, fiyatları değiştirir). Temiz başlangıç için `.wrangler/state` klasörünü silip `npm run db:migrate:local` komutunu tekrar çalıştırın.

## Maliyet
Bu ölçekte bir restoran menüsü, Cloudflare Workers ücretsiz planının (günlük 100.000 istek) ve D1 ücretsiz kotasının oldukça altında kalır.
