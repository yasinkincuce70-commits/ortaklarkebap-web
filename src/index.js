/**
 * Ortaklar Kebap – QR Dijital Menü
 * Cloudflare Worker: genel menü API'si, admin API'si ve statik dosyalar.
 *
 * Güvenlik özeti
 *  - Tüm SQL sorguları parametreli (prepare + bind) → SQL injection yok.
 *  - Arayüz verileri yalnızca textContent ile basılır + sıkı CSP → XSS yok.
 *  - Admin şifresi PBKDF2-SHA256 (100.000 tur, rastgele tuz) ile hashlenir.
 *  - Oturum: HttpOnly + Secure + SameSite=Strict çerez; veritabanında yalnızca
 *    belirtecin SHA-256 özeti tutulur.
 *  - Her admin isteği oturum kontrolünden ve köken (Origin) kontrolünden geçer.
 *  - Giriş denemeleri IP başına 15 dakikada 5 ile sınırlıdır.
 */

const SESSION_COOKIE = 'ok_admin';
const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 gün
const PBKDF2_ITERATIONS = 100000; // Workers'ın izin verdiği üst sınır
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;
const MAX_PRICE_KURUS = 100000000; // 1.000.000 TL

const PUBLIC_SETTING_KEYS = ['restaurant_name', 'tagline', 'phone', 'address', 'hours', 'footer_note', 'show_sold_out'];
const SETTING_LIMITS = { restaurant_name: 60, tagline: 100, phone: 30, address: 200, hours: 100, footer_note: 200 };

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

export default {
  async fetch(request, env, ctx) {
    let response;
    try {
      response = await route(request, env, ctx);
    } catch (err) {
      if (err instanceof HttpError) {
        response = json({ error: err.message }, err.status);
      } else {
        console.error('Beklenmeyen hata:', err && err.stack ? err.stack : err);
        response = json({ error: 'Sunucu hatası. Lütfen tekrar deneyin.' }, 500);
      }
    }
    return withSecurityHeaders(response, new URL(request.url));
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------------------------------------------ */
/* Yönlendirme                                                         */
/* ------------------------------------------------------------------ */

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/menu' && method === 'GET') return getPublicMenu(request, env);
  if (path.startsWith('/img/') && (method === 'GET' || method === 'HEAD')) return serveImage(request, env, path);
  if (path.startsWith('/api/admin/')) return routeAdmin(request, env, url, ctx);
  if (path.startsWith('/api/')) throw new HttpError(404, 'Bulunamadı.');

  if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'İzin verilmeyen yöntem.');

  // Ana sayfa: menü verisini HTML'e gömerek tek istekte hızlı açılış.
  if (path === '/' || path === '/index.html') return renderMenuPage(request, env);

  return env.ASSETS.fetch(request);
}

async function routeAdmin(request, env, url, ctx) {
  const path = url.pathname.slice('/api/admin'.length); // "/login" vb.
  const method = request.method;

  if (method !== 'GET') verifySameOrigin(request, url);

  // Oturum gerektirmeyen uçlar
  if (path === '/status' && method === 'GET') return adminStatus(request, env);
  if (path === '/setup' && method === 'POST') return adminSetup(request, env);
  if (path === '/login' && method === 'POST') return adminLogin(request, env, ctx);
  if (path === '/logout' && method === 'POST') return adminLogout(request, env);

  // Buradan sonrası yetki ister
  const session = await getSession(request, env);
  if (!session) throw new HttpError(401, 'Oturum süresi doldu. Lütfen tekrar giriş yapın.');

  if (path === '/data' && method === 'GET') return adminData(env);

  if (path === '/categories' && method === 'POST') return createCategory(request, env);
  if (path === '/categories/reorder' && method === 'POST') return reorderCategories(request, env);
  let m = path.match(/^\/categories\/(\d+)$/);
  if (m && method === 'PUT') return updateCategory(request, env, Number(m[1]));
  if (m && method === 'DELETE') return deleteCategory(env, ctx, Number(m[1]));

  if (path === '/products' && method === 'POST') return createProduct(request, env);
  if (path === '/products/reorder' && method === 'POST') return reorderProducts(request, env);
  m = path.match(/^\/products\/(\d+)$/);
  if (m && method === 'PUT') return updateProduct(request, env, Number(m[1]));
  if (m && method === 'DELETE') return deleteProduct(env, ctx, Number(m[1]));
  m = path.match(/^\/products\/(\d+)\/image$/);
  if (m && method === 'POST') return uploadProductImage(request, env, ctx, Number(m[1]));
  if (m && method === 'DELETE') return deleteProductImage(env, ctx, Number(m[1]));

  if (path === '/prices/batch' && method === 'POST') return batchPrices(request, env);
  if (path === '/prices/bulk' && method === 'POST') return bulkPercent(request, env);

  if (path === '/settings' && method === 'PUT') return updateSettings(request, env);
  if (path === '/password' && method === 'POST') return changePassword(request, env, session);

  throw new HttpError(404, 'Bulunamadı.');
}

/* ------------------------------------------------------------------ */
/* Genel menü                                                          */
/* ------------------------------------------------------------------ */

async function loadMenu(env) {
  const [settingsRes, catsRes, prodsRes] = await env.DB.batch([
    env.DB.prepare('SELECT key, value FROM settings'),
    env.DB.prepare('SELECT id, name FROM categories ORDER BY sort_order, id'),
    env.DB.prepare(
      `SELECT id, category_id, name, description, price_kurus, is_sold_out, portions, image_key
         FROM products
        WHERE is_active = 1
        ORDER BY sort_order, id`
    ),
  ]);
  const all = Object.fromEntries(settingsRes.results.map((r) => [r.key, r.value]));
  const showSoldOut = all.show_sold_out === '1';
  const settings = {};
  for (const k of PUBLIC_SETTING_KEYS) settings[k] = all[k] ?? '';

  const byCat = new Map(catsRes.results.map((c) => [c.id, { id: c.id, name: c.name, products: [] }]));
  for (const p of prodsRes.results) {
    if (p.is_sold_out && !showSoldOut) continue;
    const cat = byCat.get(p.category_id);
    if (!cat) continue;
    cat.products.push({
      id: p.id,
      name: p.name,
      description: p.description,
      price: p.price_kurus,
      portions: readPortions(p.portions),
      image: p.image_key || '',
      sold_out: p.is_sold_out === 1,
    });
  }
  return {
    version: Number(all.menu_version || 1),
    settings,
    categories: [...byCat.values()].filter((c) => c.products.length > 0),
  };
}

async function getPublicMenu(request, env) {
  const menu = await loadMenu(env);
  const etag = `"m${menu.version}"`;
  const headers = {
    'Cache-Control': 'no-cache',
    ETag: etag,
  };
  if (request.headers.get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers });
  }
  return json(menu, 200, headers);
}

async function renderMenuPage(request, env) {
  const assetUrl = new URL('/index.html', request.url);
  const [asset, menu] = await Promise.all([
    env.ASSETS.fetch(new Request(assetUrl, { method: 'GET' })),
    loadMenu(env),
  ]);
  if (!asset.ok) return asset;
  let html = await asset.text();
  // JSON, çalıştırılmayan bir <script type="application/json"> içine gömülür;
  // "<" karakteri kaçırılarak HTML içinden çıkış engellenir.
  const payload = JSON.stringify(menu)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  html = html.replace('<!--MENU_DATA-->', `<script id="menu-data" type="application/json">${payload}</script>`);
  const title = escapeHtml(menu.settings.restaurant_name || 'Menü');
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${title} – Menü</title>`);
  return new Response(request.method === 'HEAD' ? null : html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
}

/* ------------------------------------------------------------------ */
/* Kimlik doğrulama                                                    */
/* ------------------------------------------------------------------ */

async function adminStatus(request, env) {
  const row = await env.DB.prepare('SELECT 1 AS ok FROM admin WHERE id = 1').first();
  const session = row ? await getSession(request, env) : null;
  return json({
    setup_required: !row,
    setup_enabled: Boolean(env.SETUP_KEY),
    authenticated: Boolean(session),
  });
}

async function adminSetup(request, env) {
  const body = await readJson(request);
  if (!env.SETUP_KEY) {
    throw new HttpError(403, 'Kurulum anahtarı (SETUP_KEY) tanımlanmamış. README dosyasındaki adımları izleyin.');
  }
  const existing = await env.DB.prepare('SELECT 1 FROM admin WHERE id = 1').first();
  if (existing) throw new HttpError(409, 'Yönetici şifresi zaten belirlenmiş.');

  const ip = clientIp(request);
  await enforceRateLimit(env, ip);
  if (!timingSafeEqualStr(String(body.setup_key || ''), env.SETUP_KEY)) {
    await recordFailedAttempt(env, ip);
    throw new HttpError(403, 'Kurulum anahtarı hatalı.');
  }
  const password = validatePassword(body.password);
  const hash = await hashPassword(password);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO admin (id, password_hash) VALUES (1, ?)').bind(hash),
    env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip),
  ]);
  return startSession(env, ip, { ok: true });
}

async function adminLogin(request, env, ctx) {
  const body = await readJson(request);
  const ip = clientIp(request);
  await enforceRateLimit(env, ip);

  const row = await env.DB.prepare('SELECT password_hash FROM admin WHERE id = 1').first();
  if (!row) throw new HttpError(409, 'Önce yönetici şifresi belirlenmelidir.');

  const ok = await verifyPassword(String(body.password || ''), row.password_hash);
  if (!ok) {
    await recordFailedAttempt(env, ip);
    throw new HttpError(401, 'Şifre hatalı.');
  }
  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
  // Süresi dolmuş oturumları arka planda temizle
  ctx.waitUntil(
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()).run().catch(() => {})
  );
  return startSession(env, ip, { ok: true });
}

async function startSession(env, ip, body) {
  const token = randomHex(32);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), now, now + SESSION_TTL_SEC * 1000)
    .run();
  return json(body, 200, {
    'Set-Cookie': `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL_SEC}`,
  });
}

async function adminLogout(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  return json({ ok: true }, 200, {
    'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
  });
}

async function getSession(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare('SELECT token_hash, expires_at FROM sessions WHERE token_hash = ?')
    .bind(tokenHash)
    .first();
  if (!row || row.expires_at < Date.now()) return null;
  return { tokenHash };
}

async function changePassword(request, env, session) {
  const body = await readJson(request);
  const row = await env.DB.prepare('SELECT password_hash FROM admin WHERE id = 1').first();
  if (!row || !(await verifyPassword(String(body.current_password || ''), row.password_hash))) {
    throw new HttpError(400, 'Mevcut şifre hatalı.');
  }
  const password = validatePassword(body.new_password);
  const hash = await hashPassword(password);
  // Şifre değişince diğer tüm cihazlardaki oturumlar kapatılır.
  await env.DB.batch([
    env.DB.prepare("UPDATE admin SET password_hash = ?, updated_at = datetime('now') WHERE id = 1").bind(hash),
    env.DB.prepare('DELETE FROM sessions WHERE token_hash != ?').bind(session.tokenHash),
  ]);
  return json({ ok: true });
}

function validatePassword(pw) {
  const s = typeof pw === 'string' ? pw : '';
  if (s.length < 8) throw new HttpError(400, 'Şifre en az 8 karakter olmalıdır.');
  if (s.length > 128) throw new HttpError(400, 'Şifre en fazla 128 karakter olabilir.');
  return s;
}

async function enforceRateLimit(env, ip) {
  const since = Date.now() - LOGIN_WINDOW_MS;
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND attempted_at > ?')
    .bind(ip, since)
    .first();
  if (row && row.n >= LOGIN_MAX_ATTEMPTS) {
    throw new HttpError(429, 'Çok fazla hatalı deneme. Lütfen 15 dakika sonra tekrar deneyin.');
  }
}

async function recordFailedAttempt(env, ip) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)').bind(ip, now),
    env.DB.prepare('DELETE FROM login_attempts WHERE attempted_at < ?').bind(now - 24 * 60 * 60 * 1000),
  ]);
}

function verifySameOrigin(request, url) {
  // SameSite=Strict çereze ek olarak CSRF'e karşı ikinci katman.
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) throw new HttpError(403, 'Geçersiz istek kaynağı.');
  if (request.method !== 'DELETE') {
    const ct = (request.headers.get('Content-Type') || '').toLowerCase();
    const isImageUpload = /^\/api\/admin\/products\/\d+\/image$/.test(url.pathname);
    if (isImageUpload ? !ct.startsWith('multipart/form-data') : !ct.startsWith('application/json')) {
      throw new HttpError(415, 'İstek biçimi geçersiz.');
    }
  }
}

/* ------------------------------------------------------------------ */
/* Admin – veri                                                        */
/* ------------------------------------------------------------------ */

async function adminData(env) {
  const [settingsRes, catsRes, prodsRes] = await env.DB.batch([
    env.DB.prepare('SELECT key, value FROM settings'),
    env.DB.prepare('SELECT id, name, sort_order FROM categories ORDER BY sort_order, id'),
    env.DB.prepare(
      `SELECT id, category_id, name, description, price_kurus AS price, sort_order, is_active, is_sold_out, portions, image_key
         FROM products ORDER BY sort_order, id`
    ),
  ]);
  const all = Object.fromEntries(settingsRes.results.map((r) => [r.key, r.value]));
  const settings = {};
  for (const k of PUBLIC_SETTING_KEYS) settings[k] = all[k] ?? '';
  return json(
    {
      version: Number(all.menu_version || 1),
      settings,
      categories: catsRes.results,
      products: prodsRes.results.map(normalizeProduct),
    },
    200,
    { 'Cache-Control': 'no-store' }
  );
}

function bumpVersion(env) {
  return env.DB.prepare(
    "UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'menu_version'"
  );
}

/* --- Kategoriler --- */

async function createCategory(request, env) {
  const body = await readJson(request);
  const name = cleanText(body.name, 50, 'Kategori adı', true);
  const max = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').first();
  const [res] = await env.DB.batch([
    env.DB.prepare('INSERT INTO categories (name, sort_order) VALUES (?, ?) RETURNING id, name, sort_order').bind(
      name,
      max.m + 1
    ),
    bumpVersion(env),
  ]);
  return json({ category: res.results[0] }, 201);
}

async function updateCategory(request, env, id) {
  const body = await readJson(request);
  const name = cleanText(body.name, 50, 'Kategori adı', true);
  const [res] = await env.DB.batch([
    env.DB.prepare("UPDATE categories SET name = ?, updated_at = datetime('now') WHERE id = ? RETURNING id, name, sort_order").bind(
      name,
      id
    ),
    bumpVersion(env),
  ]);
  if (!res.results.length) throw new HttpError(404, 'Kategori bulunamadı.');
  return json({ category: res.results[0] });
}

async function deleteCategory(env, ctx, id) {
  const { results: imgs } = await env.DB.prepare(
    "SELECT image_key FROM products WHERE category_id = ? AND image_key != ''"
  )
    .bind(id)
    .all();
  const [, res] = await env.DB.batch([
    env.DB.prepare('DELETE FROM products WHERE category_id = ?').bind(id),
    env.DB.prepare('DELETE FROM categories WHERE id = ?').bind(id),
    bumpVersion(env),
  ]);
  if (!res.meta.changes) throw new HttpError(404, 'Kategori bulunamadı.');
  for (const r of imgs) removeImageFiles(env, ctx, r.image_key);
  return json({ ok: true });
}

async function reorderCategories(request, env) {
  const body = await readJson(request);
  const ids = parseIdList(body.ids);
  const stmts = ids.map((id, i) =>
    env.DB.prepare('UPDATE categories SET sort_order = ? WHERE id = ?').bind(i + 1, id)
  );
  stmts.push(bumpVersion(env));
  await env.DB.batch(stmts);
  return json({ ok: true });
}

/* --- Ürünler --- */

async function createProduct(request, env) {
  const body = await readJson(request);
  const name = cleanText(body.name, 80, 'Ürün adı', true);
  const description = cleanText(body.description ?? '', 300, 'Açıklama', false);
  const portions = parsePortions(body.portions ?? []);
  // Porsiyon tanımlıysa ilk porsiyonun fiyatı ürünün varsayılan fiyatı olur.
  const price = portions.length ? portions[0].price : parsePrice(body.price);
  const categoryId = await requireCategory(env, body.category_id);
  const max = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM products WHERE category_id = ?')
    .bind(categoryId)
    .first();
  const [res] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO products (category_id, name, description, price_kurus, sort_order, portions)
       VALUES (?, ?, ?, ?, ?, ?)
       RETURNING id, category_id, name, description, price_kurus AS price, sort_order, is_active, is_sold_out, portions, image_key`
    ).bind(categoryId, name, description, price, max.m + 1, JSON.stringify(portions)),
    bumpVersion(env),
  ]);
  return json({ product: normalizeProduct(res.results[0]) }, 201);
}

async function updateProduct(request, env, id) {
  const body = await readJson(request);
  const current = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
  if (!current) throw new HttpError(404, 'Ürün bulunamadı.');

  const sets = [];
  const binds = [];
  if ('name' in body) {
    sets.push('name = ?');
    binds.push(cleanText(body.name, 80, 'Ürün adı', true));
  }
  if ('description' in body) {
    sets.push('description = ?');
    binds.push(cleanText(body.description ?? '', 300, 'Açıklama', false));
  }
  if ('portions' in body) {
    const portions = parsePortions(body.portions);
    sets.push('portions = ?');
    binds.push(JSON.stringify(portions));
    if (portions.length) {
      // Porsiyonlu üründe varsayılan fiyat = ilk porsiyonun fiyatı
      sets.push('price_kurus = ?');
      binds.push(portions[0].price);
    } else if ('price' in body) {
      sets.push('price_kurus = ?');
      binds.push(parsePrice(body.price));
    }
  } else if ('price' in body) {
    if (readPortions(current.portions).length) {
      throw new HttpError(400, 'Bu ürünün porsiyonları var; fiyatları porsiyon üzerinden değiştirin.');
    }
    sets.push('price_kurus = ?');
    binds.push(parsePrice(body.price));
  }
  if ('is_active' in body) {
    sets.push('is_active = ?');
    binds.push(body.is_active ? 1 : 0);
  }
  if ('is_sold_out' in body) {
    sets.push('is_sold_out = ?');
    binds.push(body.is_sold_out ? 1 : 0);
  }
  if ('category_id' in body) {
    const categoryId = await requireCategory(env, body.category_id);
    if (categoryId !== current.category_id) {
      const max = await env.DB.prepare(
        'SELECT COALESCE(MAX(sort_order), 0) AS m FROM products WHERE category_id = ?'
      )
        .bind(categoryId)
        .first();
      sets.push('category_id = ?', 'sort_order = ?');
      binds.push(categoryId, max.m + 1);
    }
  }
  if (!sets.length) throw new HttpError(400, 'Güncellenecek alan yok.');
  sets.push("updated_at = datetime('now')");

  const [res] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE products SET ${sets.join(', ')} WHERE id = ?
       RETURNING id, category_id, name, description, price_kurus AS price, sort_order, is_active, is_sold_out, portions, image_key`
    ).bind(...binds, id),
    bumpVersion(env),
  ]);
  return json({ product: normalizeProduct(res.results[0]) });
}

async function deleteProduct(env, ctx, id) {
  const [res] = await env.DB.batch([
    env.DB.prepare('DELETE FROM products WHERE id = ? RETURNING image_key').bind(id),
    bumpVersion(env),
  ]);
  if (!res.results.length) throw new HttpError(404, 'Ürün bulunamadı.');
  removeImageFiles(env, ctx, res.results[0].image_key);
  return json({ ok: true });
}

/* --- Görseller (R2) --- */

// Tarayıcıda kırpılıp hazırlanan üç boyut. Ölçüler sunucuda da doğrulanır.
const IMAGE_SIZES = {
  thumb: { w: 400, h: 280, maxBytes: 400 * 1024 },
  display: { w: 1200, h: 840, maxBytes: 2 * 1024 * 1024 },
  full: { w: 2000, h: 1400, maxBytes: 10 * 1024 * 1024 }, // Uber Eats (Trendyol Go) üst sınırı 10 MB
};
const IMAGE_KEY_RE = /^[0-9a-f]{20}$/;

function imagesBinding(env) {
  if (!env.IMAGES) throw new HttpError(503, 'Görsel depolama (R2) henüz bağlanmamış.');
  return env.IMAGES;
}

function removeImageFiles(env, ctx, key) {
  if (!key || !IMAGE_KEY_RE.test(key) || !env.IMAGES) return;
  ctx.waitUntil(env.IMAGES.delete(Object.keys(IMAGE_SIZES).map((s) => `p/${key}/${s}.jpg`)).catch(() => {}));
}

/** JPEG başlığından genişlik/yüksekliği okur; JPEG değilse null döner. */
export function jpegSize(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    // SOF0..SOF15 (DHT/JPG/DAC hariç)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { h: (bytes[i + 5] << 8) | bytes[i + 6], w: (bytes[i + 7] << 8) | bytes[i + 8] };
    }
    i += 2 + len;
  }
  return null;
}

async function uploadProductImage(request, env, ctx, id) {
  const bucket = imagesBinding(env);
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > 14 * 1024 * 1024) throw new HttpError(413, 'Görsel çok büyük.');
  const current = await env.DB.prepare('SELECT image_key FROM products WHERE id = ?').bind(id).first();
  if (!current) throw new HttpError(404, 'Ürün bulunamadı.');

  let form;
  try {
    form = await request.formData();
  } catch {
    throw new HttpError(400, 'Geçersiz görsel yüklemesi.');
  }
  const files = {};
  for (const [size, spec] of Object.entries(IMAGE_SIZES)) {
    const f = form.get(size);
    if (!f || typeof f === 'string') throw new HttpError(400, 'Görsel dosyası eksik.');
    if (f.size > spec.maxBytes) throw new HttpError(413, 'Görsel dosyası çok büyük.');
    const bytes = new Uint8Array(await f.arrayBuffer());
    const dim = jpegSize(bytes);
    if (!dim) throw new HttpError(400, 'Görsel JPEG formatında olmalıdır.');
    if (dim.w !== spec.w || dim.h !== spec.h) throw new HttpError(400, 'Görsel ölçüleri hatalı.');
    files[size] = bytes;
  }

  const key = randomHex(10);
  await Promise.all(
    Object.entries(files).map(([size, bytes]) =>
      bucket.put(`p/${key}/${size}.jpg`, bytes, {
        httpMetadata: { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000, immutable' },
      })
    )
  );
  const [res] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE products SET image_key = ?, updated_at = datetime('now') WHERE id = ?
       RETURNING id, category_id, name, description, price_kurus AS price, sort_order, is_active, is_sold_out, portions, image_key`
    ).bind(key, id),
    bumpVersion(env),
  ]);
  if (!res.results.length) {
    removeImageFiles(env, ctx, key);
    throw new HttpError(404, 'Ürün bulunamadı.');
  }
  removeImageFiles(env, ctx, current.image_key); // eski görseli sil
  return json({ product: normalizeProduct(res.results[0]) });
}

async function deleteProductImage(env, ctx, id) {
  const current = await env.DB.prepare('SELECT image_key FROM products WHERE id = ?').bind(id).first();
  if (!current) throw new HttpError(404, 'Ürün bulunamadı.');
  const [res] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE products SET image_key = '', updated_at = datetime('now') WHERE id = ?
       RETURNING id, category_id, name, description, price_kurus AS price, sort_order, is_active, is_sold_out, portions, image_key`
    ).bind(id),
    bumpVersion(env),
  ]);
  removeImageFiles(env, ctx, current.image_key);
  return json({ product: normalizeProduct(res.results[0]) });
}

async function serveImage(request, env, path) {
  const m = path.match(/^\/img\/([0-9a-f]{20})\/(thumb|display|full)\.jpg$/);
  if (!m || !env.IMAGES) throw new HttpError(404, 'Bulunamadı.');
  const obj = await env.IMAGES.get(`p/${m[1]}/${m[2]}.jpg`, { onlyIf: request.headers });
  if (!obj) throw new HttpError(404, 'Bulunamadı.');
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : obj.body, { headers });
}

async function reorderProducts(request, env) {
  const body = await readJson(request);
  const ids = parseIdList(body.ids);
  const stmts = ids.map((id, i) => env.DB.prepare('UPDATE products SET sort_order = ? WHERE id = ?').bind(i + 1, id));
  stmts.push(bumpVersion(env));
  await env.DB.batch(stmts);
  return json({ ok: true });
}

/* --- Fiyatlar --- */

async function batchPrices(request, env) {
  const body = await readJson(request);
  if (!Array.isArray(body.items) || !body.items.length) throw new HttpError(400, 'Değişiklik yok.');
  if (body.items.length > 1000) throw new HttpError(400, 'Tek seferde en fazla 1000 ürün güncellenebilir.');
  const stmts = body.items.map((it) => {
    const id = toId(it && it.id);
    if (it && 'portions' in it) {
      const portions = parsePortions(it.portions);
      if (!portions.length) throw new HttpError(400, 'Porsiyon listesi boş olamaz.');
      return env.DB.prepare(
        "UPDATE products SET portions = ?, price_kurus = ?, updated_at = datetime('now') WHERE id = ?"
      ).bind(JSON.stringify(portions), portions[0].price, id);
    }
    const price = parsePrice(it && it.price);
    // Porsiyonlu ürünlerde tek fiyat güncellemesi yapılmaz
    return env.DB.prepare(
      "UPDATE products SET price_kurus = ?, updated_at = datetime('now') WHERE id = ? AND portions = '[]'"
    ).bind(price, id);
  });
  stmts.push(bumpVersion(env));
  await env.DB.batch(stmts);
  return json({ ok: true, updated: body.items.length });
}

async function bulkPercent(request, env) {
  const body = await readJson(request);
  const ids = parseIdList(body.ids);
  if (!ids.length) throw new HttpError(400, 'Lütfen en az bir ürün seçin.');
  const percent = Number(String(body.percent ?? '').replace(',', '.'));
  if (!Number.isFinite(percent) || percent < -90 || percent > 500 || percent === 0) {
    throw new HttpError(400, 'Yüzde değeri -90 ile 500 arasında ve sıfırdan farklı olmalıdır.');
  }
  const rounding = String(body.rounding || 'none');
  const unit = { none: 1, '1': 100, '5': 500, '10': 1000 }[rounding];
  if (!unit) throw new HttpError(400, 'Geçersiz yuvarlama seçeneği.');

  const placeholders = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT id, price_kurus, portions FROM products WHERE id IN (${placeholders})`
  )
    .bind(...ids)
    .all();
  const updates = results.map((p) => {
    const portions = readPortions(p.portions).map((o) => ({ name: o.name, price: applyPercent(o.price, percent, unit) }));
    return {
      id: p.id,
      price: portions.length ? portions[0].price : applyPercent(p.price_kurus, percent, unit),
      portions,
    };
  });
  const stmts = updates.map((u) =>
    env.DB.prepare(
      "UPDATE products SET price_kurus = ?, portions = ?, updated_at = datetime('now') WHERE id = ?"
    ).bind(u.price, JSON.stringify(u.portions), u.id)
  );
  stmts.push(bumpVersion(env));
  await env.DB.batch(stmts);
  return json({ ok: true, updated: updates });
}

export function applyPercent(priceKurus, percent, unit) {
  const raw = (priceKurus * (100 + percent)) / 100;
  const rounded = Math.round(raw / unit) * unit;
  return Math.max(0, Math.min(MAX_PRICE_KURUS, rounded));
}

/* --- Ayarlar --- */

async function updateSettings(request, env) {
  const body = await readJson(request);
  const stmts = [];
  for (const [key, limit] of Object.entries(SETTING_LIMITS)) {
    if (key in body) {
      const value = cleanText(body[key] ?? '', limit, 'Alan', key === 'restaurant_name');
      stmts.push(env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(key, value));
    }
  }
  if ('show_sold_out' in body) {
    stmts.push(
      env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('show_sold_out', ?)").bind(
        body.show_sold_out ? '1' : '0'
      )
    );
  }
  if (!stmts.length) throw new HttpError(400, 'Güncellenecek ayar yok.');
  stmts.push(bumpVersion(env));
  await env.DB.batch(stmts);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ */
/* Yardımcılar                                                         */
/* ------------------------------------------------------------------ */

async function requireCategory(env, rawId) {
  const id = toId(rawId);
  const row = await env.DB.prepare('SELECT id FROM categories WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(400, 'Geçerli bir kategori seçin.');
  return id;
}

function normalizeProduct(p) {
  return { ...p, portions: readPortions(p.portions), is_active: p.is_active === 1, is_sold_out: p.is_sold_out === 1 };
}

const MAX_PORTIONS = 8;

/** Veritabanındaki JSON metnini güvenle diziye çevirir. */
function readPortions(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((o) => o && typeof o.name === 'string' && Number.isInteger(o.price) && o.price >= 0)
      .map((o) => ({ name: o.name, price: o.price }));
  } catch {
    return [];
  }
}

/** İstekten gelen porsiyon listesini doğrular. Boş dizi = porsiyon yok (tek fiyat). */
function parsePortions(v) {
  if (!Array.isArray(v)) throw new HttpError(400, 'Geçersiz porsiyon listesi.');
  if (v.length > MAX_PORTIONS) throw new HttpError(400, `En fazla ${MAX_PORTIONS} porsiyon eklenebilir.`);
  return v.map((o) => {
    if (!o || typeof o !== 'object') throw new HttpError(400, 'Geçersiz porsiyon.');
    return { name: cleanText(o.name, 30, 'Porsiyon adı', true), price: parsePrice(o.price) };
  });
}

function toId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Geçersiz kimlik.');
  return n;
}

function parseIdList(v) {
  if (!Array.isArray(v)) throw new HttpError(400, 'Geçersiz liste.');
  if (v.length > 1000) throw new HttpError(400, 'Liste çok uzun.');
  return [...new Set(v.map(toId))];
}

/**
 * Fiyat girdisi → kuruş (tam sayı)
 *  - Sayı verilirse KURUŞ kabul edilir ve tam sayı olmalıdır (45000 = 450,00 TL).
 *  - Metin verilirse TL kabul edilir: "450", "450,50", "1.250,00".
 */
export function parsePrice(v) {
  let n;
  if (typeof v === 'number') {
    if (!Number.isInteger(v) || v < 0) throw new HttpError(400, 'Geçerli bir fiyat girin.');
    if (v > MAX_PRICE_KURUS) throw new HttpError(400, 'Fiyat çok yüksek.');
    return v;
  } else if (typeof v === 'string') {
    let s = v.trim().replace(/\s|₺|TL/gi, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); // Türkçe biçim
    if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new HttpError(400, 'Geçerli bir fiyat girin (ör. 450 veya 450,50).');
    n = Number(s);
  } else {
    throw new HttpError(400, 'Fiyat gerekli.');
  }
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'Geçerli bir fiyat girin.');
  const kurus = Math.round(n * 100);
  if (kurus > MAX_PRICE_KURUS) throw new HttpError(400, 'Fiyat çok yüksek.');
  return kurus;
}

function cleanText(v, maxLen, label, required) {
  if (v !== null && v !== undefined && typeof v !== 'string') throw new HttpError(400, `${label} geçersiz.`);
  // Kontrol karakterlerini temizle, boşlukları sadeleştir
  const s = String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (required && !s) throw new HttpError(400, `${label} boş olamaz.`);
  if (s.length > maxLen) throw new HttpError(400, `${label} en fazla ${maxLen} karakter olabilir.`);
  return s;
}

async function readJson(request) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > 200000) throw new HttpError(413, 'İstek çok büyük.');
  try {
    const data = await request.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new HttpError(400, 'Geçersiz istek gövdesi.');
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

function withSecurityHeaders(response, url) {
  const res = new Response(response.body, response);
  const h = res.headers;
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'same-origin');
  h.set('X-Frame-Options', 'SAMEORIGIN');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  h.set('Strict-Transport-Security', 'max-age=31536000');
  const ct = h.get('Content-Type') || '';
  if (ct.includes('text/html')) h.set('Content-Security-Policy', CSP);
  if (url.pathname.startsWith('/admin') || url.pathname.startsWith('/api/admin')) {
    h.set('X-Robots-Tag', 'noindex, nofollow');
    h.set('Cache-Control', 'no-store');
  }
  return res;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1 && part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'local';
}

/* --- Kriptografi --- */

const enc = new TextEncoder();

function randomHex(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function b64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

function unb64(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;
  const iterations = Number(parts[1]);
  const salt = unb64(parts[2]);
  const expected = unb64(parts[3]);
  const actual = await pbkdf2(password, salt, iterations);
  return timingSafeEqualBytes(actual, expected);
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function timingSafeEqualStr(a, b) {
  const ea = enc.encode(a);
  const eb = enc.encode(b);
  // Uzunluk farkını da sabit zamanlı karşılaştır
  const len = Math.max(ea.length, eb.length);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < len; i++) diff |= (ea[i] || 0) ^ (eb[i] || 0);
  return diff === 0;
}
