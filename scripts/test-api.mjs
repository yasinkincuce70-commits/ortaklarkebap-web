// Uçtan uca API testi. Kullanım: önce `npm run dev`, sonra
//   SETUP_KEY=... node scripts/test-api.mjs [http://127.0.0.1:8787]
// Not: Testler yerel veritabanını değiştirir; yalnızca yerelde çalıştırın.

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const SETUP_KEY = process.env.SETUP_KEY || 'yerel-test-anahtari-123';
let cookie = '';
let passed = 0;
let failed = 0;

function check(name, cond, extra) {
  if (cond) { passed++; console.log('  ✓', name); }
  else { failed++; console.log('  ✗', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function req(method, path, body, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (cookie && !opts.noCookie) headers.Cookie = cookie;
  if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method, headers, redirect: 'manual',
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie && !opts.noCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, headers: res.headers, data };
}

const menu = async () => (await req('GET', '/api/menu', undefined, { noCookie: true })).data;
const findP = (m, name) => m.categories.flatMap((c) => c.products).find((p) => p.name === name);

console.log('Genel sayfalar');
let r = await req('GET', '/');
check('Ana sayfa 200', r.status === 200);
check('Menü verisi HTML içine gömülü', String(r.data).includes('id="menu-data"'));
check('CSP başlığı var', (r.headers.get('content-security-policy') || '').includes("script-src 'self'"));
r = await req('GET', '/admin');
check('/admin → /admin/ yönlendirmesi', [301, 302, 307, 308].includes(r.status) && (r.headers.get('location') || '').endsWith('/admin/'), r.status);
r = await req('GET', '/admin/');
check('Admin sayfası 200 + noindex', r.status === 200 && r.headers.get('x-robots-tag') === 'noindex, nofollow');
r = await req('GET', '/menu.css');
check('Statik CSS', r.status === 200);

console.log('Yetkisiz erişim');
r = await req('GET', '/api/admin/status');
check('Kurulum gerekli', r.data.setup_required === true, r.data);
r = await req('GET', '/api/admin/data');
check('Oturumsuz veri → 401', r.status === 401);
r = await req('PUT', '/api/admin/products/1', { price: 1 });
check('Oturumsuz fiyat değişikliği → 401', r.status === 401);
r = await req('POST', '/api/admin/login', { password: 'x' });
check('Kurulum öncesi giriş → 409', r.status === 409);

console.log('İlk kurulum');
r = await req('POST', '/api/admin/setup', { setup_key: 'yanlis', password: 'Kebap2026!' });
check('Yanlış kurulum anahtarı → 403', r.status === 403);
r = await req('POST', '/api/admin/setup', { setup_key: SETUP_KEY, password: 'kisa' });
check('Kısa şifre → 400', r.status === 400);
r = await req('POST', '/api/admin/setup', { setup_key: SETUP_KEY, password: 'Kebap2026!' });
check('Kurulum başarılı + çerez', r.status === 200 && cookie.startsWith('ok_admin='), r);
check('Çerez HttpOnly/Secure/SameSite=Strict', /HttpOnly/.test(r.headers.get('set-cookie')) && /Secure/.test(r.headers.get('set-cookie')) && /SameSite=Strict/.test(r.headers.get('set-cookie')));
r = await req('POST', '/api/admin/setup', { setup_key: SETUP_KEY, password: 'BaskaSifre1' });
check('İkinci kurulum engellendi → 409', r.status === 409);

console.log('Veri');
r = await req('GET', '/api/admin/data');
check('Admin verisi', r.status === 200 && r.data.categories.length === 6 && r.data.products.length === 28, [r.data.categories?.length, r.data.products?.length]);
const v0 = (await menu()).version;

console.log('Ürün işlemleri');
r = await req('POST', '/api/admin/products', { name: 'Test Lahmacun', price: '95,50', category_id: 1, description: 'Deneme' });
check('Ürün ekle', r.status === 201 && r.data.product.price === 9550, r.data);
const testId = r.data.product.id;
let m = await menu();
check('Yeni ürün menüde', findP(m, 'Test Lahmacun')?.price === 9550);
check('Menü sürümü arttı', m.version > v0);

r = await req('PUT', `/api/admin/products/${testId}`, { name: 'Test Lahmacun 2', price: '1.250,00', description: '' });
check('Ad/fiyat/açıklama düzenle', r.status === 200 && r.data.product.price === 125000 && r.data.product.name === 'Test Lahmacun 2', r.data);
r = await req('PUT', `/api/admin/products/${testId}`, { category_id: 3 });
check('Kategori değiştir', r.data.product.category_id === 3);
r = await req('PUT', `/api/admin/products/${testId}`, { price: 'abc' });
check('Geçersiz fiyat → 400', r.status === 400);
r = await req('PUT', `/api/admin/products/${testId}`, { price: -5 });
check('Negatif fiyat → 400', r.status === 400);
r = await req('POST', '/api/admin/products', { name: 'X', price: 10, category_id: 999 });
check('Olmayan kategori → 400', r.status === 400);
r = await req('POST', '/api/admin/products', { name: '   ', price: 10, category_id: 1 });
check('Boş ad → 400', r.status === 400);

r = await req('PUT', `/api/admin/products/${testId}`, { is_active: false });
m = await menu();
check('Pasif ürün menüde görünmez', r.data.product.is_active === false && !findP(m, 'Test Lahmacun 2'));
r = await req('PUT', `/api/admin/products/${testId}`, { is_active: true, is_sold_out: true });
m = await menu();
check('Tükenen ürün gizlenir', !findP(m, 'Test Lahmacun 2'));
await req('PUT', '/api/admin/settings', { show_sold_out: true });
m = await menu();
check('Ayar açıkken "Tükendi" olarak görünür', findP(m, 'Test Lahmacun 2')?.sold_out === true);
await req('PUT', '/api/admin/settings', { show_sold_out: false });
r = await req('PUT', `/api/admin/products/${testId}`, { is_sold_out: false });
m = await menu();
check('Tekrar aktif edildi', !!findP(m, 'Test Lahmacun 2'));

console.log('Canlı güncelleme (ETag)');
let res = await fetch(BASE + '/api/menu');
const etag = res.headers.get('etag');
res = await fetch(BASE + '/api/menu', { headers: { 'If-None-Match': etag } });
check('Değişiklik yokken 304', res.status === 304);
await req('PUT', '/api/admin/products/1', { price: '460' });
res = await fetch(BASE + '/api/menu', { headers: { 'If-None-Match': etag } });
const fresh = await res.json();
check('Değişiklik sonrası yeni veri', res.status === 200 && findP(fresh, 'Adana Kebap').price === 46000);

console.log('Fiyatlar');
r = await req('POST', '/api/admin/prices/batch', { items: [{ id: 1, price: 45000 }, { id: 2, price: '455' }] });
check('Çoklu fiyat kaydı', r.status === 200 && r.data.updated === 2);
m = await menu();
check('Çoklu fiyat menüye yansıdı', findP(m, 'Adana Kebap').price === 45000 && findP(m, 'Urfa Kebap').price === 45500);
const drinkIds = (await req('GET', '/api/admin/data')).data.products.filter((p) => p.category_id === 6).map((p) => p.id);
r = await req('POST', '/api/admin/prices/bulk', { ids: drinkIds, percent: 12, rounding: '5' });
m = await menu();
// Ayran 50 * 1.12 = 56 → en yakın 5 = 55; Kola 70*1.12=78.4 → 80; Su 25*1.12=28 → 30
check('Toplu %12 + 5 TL yuvarlama', findP(m, 'Ayran').price === 5500 && findP(m, 'Kola').price === 8000 && findP(m, 'Su').price === 3000,
  [findP(m, 'Ayran').price, findP(m, 'Kola').price, findP(m, 'Su').price]);
r = await req('POST', '/api/admin/prices/bulk', { ids: [findP(m, 'Çay').id], percent: 10, rounding: 'none' });
m = await menu();
check('Yuvarlamasız %10 (Çay 35 → 38,50)', findP(m, 'Çay').price === 3850, findP(m, 'Çay').price);
r = await req('POST', '/api/admin/prices/bulk', { ids: drinkIds, percent: 900 });
check('Aşırı yüzde reddedildi', r.status === 400);

console.log('Sıralama');
r = await req('POST', '/api/admin/products/reorder', { ids: [2, 1, 3, 4, 5, 6] });
m = await menu();
check('Ürün sırası değişti', m.categories[0].products[0].name === 'Urfa Kebap');
r = await req('POST', '/api/admin/categories/reorder', { ids: [6, 1, 2, 3, 4, 5] });
m = await menu();
check('Kategori sırası değişti', m.categories[0].name === 'İçecekler');
await req('POST', '/api/admin/categories/reorder', { ids: [1, 2, 3, 4, 5, 6] });

console.log('Kategoriler');
r = await req('POST', '/api/admin/categories', { name: 'Tatlılar' });
check('Kategori ekle', r.status === 201);
const tatliId = r.data.category.id;
r = await req('PUT', `/api/admin/categories/${tatliId}`, { name: 'Tatlılar & Künefe' });
check('Kategori yeniden adlandır', r.data.category.name === 'Tatlılar & Künefe');
await req('POST', '/api/admin/products', { name: 'Künefe', price: '180', category_id: tatliId });
m = await menu();
check('Yeni kategori menüde', m.categories.some((c) => c.name === 'Tatlılar & Künefe'));
r = await req('DELETE', `/api/admin/categories/${tatliId}`);
const after = (await req('GET', '/api/admin/data')).data;
check('Kategori + ürünleri silindi', r.status === 200 && !after.categories.some((c) => c.id === tatliId) && !after.products.some((p) => p.name === 'Künefe'));

console.log('Porsiyonlar');
m = await menu();
check('Porsiyonsuz ürün varsayılan tek fiyatla', Array.isArray(findP(m, 'Adana Kebap').portions) && findP(m, 'Adana Kebap').portions.length === 0 && findP(m, 'Adana Kebap').price === 45000);
r = await req('PUT', '/api/admin/products/1', { portions: [{ name: 'Yarım', price: '250' }, { name: '1 Porsiyon', price: '450' }, { name: '1,5 Porsiyon', price: '650,50' }] });
check('Porsiyon ekle', r.status === 200 && r.data.product.portions.length === 3 && r.data.product.portions[2].price === 65050, r.data);
check('Varsayılan fiyat = ilk porsiyon', r.data.product.price === 25000);
m = await menu();
check('Porsiyonlar menüde', findP(m, 'Adana Kebap').portions.map((o) => o.name).join('|') === 'Yarım|1 Porsiyon|1,5 Porsiyon');
r = await req('PUT', '/api/admin/products/1', { price: '500' });
check('Porsiyonlu üründe tek fiyat değişikliği reddedilir', r.status === 400);
r = await req('PUT', '/api/admin/products/1', { portions: [{ name: '', price: '10' }] });
check('Boş porsiyon adı reddedilir', r.status === 400);
r = await req('PUT', '/api/admin/products/1', { portions: [{ name: 'X', price: 'abc' }] });
check('Geçersiz porsiyon fiyatı reddedilir', r.status === 400);
r = await req('PUT', '/api/admin/products/1', { portions: Array.from({ length: 9 }, (_, i) => ({ name: 'P' + i, price: '1' })) });
check('9 porsiyon reddedilir', r.status === 400);
r = await req('POST', '/api/admin/prices/batch', { items: [{ id: 1, portions: [{ name: 'Yarım', price: 26000 }, { name: '1 Porsiyon', price: 46000 }, { name: '1,5 Porsiyon', price: 66000 }] }, { id: 1, price: 99999 }] });
m = await menu();
check('Fiyatlar sekmesi porsiyon kaydı (tek fiyat yok sayıldı)', findP(m, 'Adana Kebap').portions[1].price === 46000 && findP(m, 'Adana Kebap').price === 26000);
r = await req('POST', '/api/admin/prices/bulk', { ids: [1], percent: 10, rounding: '10' });
m = await menu();
// 260*1.1=286→290, 460*1.1=506→510, 660*1.1=726→730
check('Toplu % porsiyonlara uygulandı', findP(m, 'Adana Kebap').portions.map((o) => o.price).join(',') === '29000,51000,73000', findP(m, 'Adana Kebap').portions);
r = await req('POST', '/api/admin/products', { name: 'Porsiyonlu Yeni', category_id: 2, portions: [{ name: 'Küçük', price: '100' }, { name: 'Büyük', price: '150' }] });
check('Porsiyonla yeni ürün (fiyatsız)', r.status === 201 && r.data.product.price === 10000 && r.data.product.portions.length === 2, r.data);
await req('DELETE', `/api/admin/products/${r.data.product.id}`);
r = await req('PUT', '/api/admin/products/1', { portions: [], price: '450' });
m = await menu();
check('Porsiyonlar kaldırılınca tek fiyata döner', findP(m, 'Adana Kebap').portions.length === 0 && findP(m, 'Adana Kebap').price === 45000);
const xssP = await req('PUT', '/api/admin/products/2', { portions: [{ name: '<script>x</script>', price: '1' }] });
const html2 = (await req('GET', '/', undefined, { noCookie: true })).data;
check('Porsiyon adında XSS kaçırılmış', xssP.status === 200 && !html2.includes('<script>x</script>'));
await req('PUT', '/api/admin/products/2', { portions: [], price: '455' });

console.log('Görseller');
// Sadece başlık içeren küçük JPEG (FFD8 + SOF0 + FFD9) – ölçü doğrulaması için yeterli
const fakeJpeg = (w, h) => new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const imgForm = (sizes) => {
  const fd = new FormData();
  for (const [k, [w, h]] of Object.entries(sizes)) fd.append(k, new Blob([fakeJpeg(w, h)], { type: 'image/jpeg' }), k + '.jpg');
  return fd;
};
const okSizes = { full: [2000, 1400], display: [1200, 840], thumb: [400, 280] };
const upload = (id, fd, withCookie = true) => fetch(BASE + `/api/admin/products/${id}/image`, { method: 'POST', body: fd, headers: withCookie ? { Cookie: cookie } : {} });
res = await upload(3, imgForm(okSizes), false);
check('Oturumsuz görsel yükleme → 401', res.status === 401);
res = await upload(3, imgForm({ ...okSizes, full: [1000, 700] }));
check('Yanlış ölçülü görsel reddedilir', res.status === 400);
{
  const fd = imgForm({ display: [1200, 840], thumb: [400, 280] });
  fd.append('full', new Blob(['<svg/>'], { type: 'image/jpeg' }), 'full.jpg');
  res = await upload(3, fd);
  check('JPEG olmayan dosya reddedilir', res.status === 400);
}
res = await upload(3, imgForm(okSizes));
let up = await res.json();
check('Görsel yüklendi', res.status === 200 && /^[0-9a-f]{20}$/.test(up.product.image_key), up);
const key1 = up.product.image_key;
m = await menu();
check('Görsel menüde', findP(m, 'Beyti Sarma').image === key1);
res = await fetch(BASE + `/img/${key1}/full.jpg`);
check('Görsel sunuluyor (full, immutable önbellek)', res.status === 200 && res.headers.get('content-type') === 'image/jpeg' && /immutable/.test(res.headers.get('cache-control') || ''));
res = await fetch(BASE + `/img/${key1}/thumb.jpg`);
check('Küçük görsel sunuluyor', res.status === 200);
res = await upload(3, imgForm(okSizes));
up = await res.json();
const key2 = up.product.image_key;
await new Promise((r) => setTimeout(r, 300));
res = await fetch(BASE + `/img/${key1}/full.jpg`);
check('Görsel değişince eskisi silindi', key2 !== key1 && res.status === 404);
res = await fetch(BASE + '/img/../x.jpg');
check('Geçersiz görsel yolu → 404', res.status === 404);
r = await req('DELETE', '/api/admin/products/3/image');
m = await menu();
await new Promise((r) => setTimeout(r, 300));
res = await fetch(BASE + `/img/${key2}/full.jpg`);
check('Görsel kaldırıldı', r.status === 200 && findP(m, 'Beyti Sarma').image === '' && res.status === 404);
r = await req('POST', '/api/admin/products', { name: 'Görselli Silinecek', price: '10', category_id: 1 });
const gid = r.data.product.id;
res = await upload(gid, imgForm(okSizes));
const key3 = (await res.json()).product.image_key;
await req('DELETE', `/api/admin/products/${gid}`);
await new Promise((r) => setTimeout(r, 300));
res = await fetch(BASE + `/img/${key3}/full.jpg`);
check('Ürün silinince görseli de silindi', res.status === 404);

console.log('Güvenlik');
const xss = '<img src=x onerror=alert(1)></script><script>alert(2)</script>';
r = await req('POST', '/api/admin/products', { name: xss.slice(0, 80), price: 1, category_id: 1 });
const xssId = r.data.product.id;
const html = (await req('GET', '/', undefined, { noCookie: true })).data;
check('XSS: HTML içinde kaçırılmış', !html.includes('<img src=x') && !html.includes('</script><script>alert'));
const sqli = "'); DROP TABLE products; --";
r = await req('POST', '/api/admin/products', { name: sqli, price: 1, category_id: 1 });
const sqliId = r.data.product.id;
m = await menu();
check('SQL injection: metin olarak saklandı, tablo sağlam', !!findP(m, sqli) && m.categories.length >= 6);
r = await req('POST', '/api/admin/products', { name: 'X', price: 1, category_id: '1 OR 1=1' });
check('Kimlikte enjeksiyon reddedildi', r.status === 400);
r = await req('POST', '/api/admin/categories', { name: 'Kötü' }, { headers: { Origin: 'https://evil.example' } });
check('Yabancı kökenli istek → 403', r.status === 403);
r = await req('POST', '/api/admin/categories', 'name=Kotu', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
check('JSON olmayan istek → 415', r.status === 415);
r = await req('GET', '/api/admin/data', undefined, { headers: { Cookie: 'ok_admin=' + 'a'.repeat(64) }, noCookie: true });
check('Sahte oturum → 401', r.status === 401);
await req('DELETE', `/api/admin/products/${xssId}`);
await req('DELETE', `/api/admin/products/${sqliId}`);
r = await req('DELETE', `/api/admin/products/${testId}`);
check('Ürün sil', r.status === 200);
r = await req('DELETE', `/api/admin/products/${testId}`);
check('Silinmiş ürünü tekrar sil → 404', r.status === 404);

console.log('Ayarlar ve şifre');
r = await req('PUT', '/api/admin/settings', { phone: '0 (212) 555 00 00', address: 'Örnek Mah. Kebap Sk. No:1', hours: 'Her gün 11:00 – 23:00' });
m = await menu();
check('Ayarlar menüye yansıdı', m.settings.phone === '0 (212) 555 00 00');
r = await req('POST', '/api/admin/password', { current_password: 'yanlis', new_password: 'YeniSifre2026' });
check('Yanlış mevcut şifre → 400', r.status === 400);
r = await req('POST', '/api/admin/password', { current_password: 'Kebap2026!', new_password: 'YeniSifre2026' });
check('Şifre değişti', r.status === 200);

console.log('Çıkış ve giriş');
await req('POST', '/api/admin/logout', {});
r = await req('GET', '/api/admin/data');
check('Çıkış sonrası → 401', r.status === 401);
r = await req('POST', '/api/admin/login', { password: 'Kebap2026!' });
check('Eski şifre geçersiz', r.status === 401);
r = await req('POST', '/api/admin/login', { password: 'YeniSifre2026' });
check('Yeni şifre ile giriş', r.status === 200);
await req('POST', '/api/admin/logout', {});
for (let i = 0; i < 5; i++) await req('POST', '/api/admin/login', { password: 'yanlis' + i });
r = await req('POST', '/api/admin/login', { password: 'YeniSifre2026' });
check('5 hatalı denemeden sonra kilit → 429', r.status === 429, r.status);

console.log(`\nSonuç: ${passed} başarılı, ${failed} başarısız`);
process.exit(failed ? 1 : 0);
