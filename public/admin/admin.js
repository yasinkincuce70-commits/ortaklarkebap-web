(() => {
  'use strict';

  /* ---------------------------------------------------------------- */
  /* Yardımcılar                                                       */
  /* ---------------------------------------------------------------- */

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  // Güvenli DOM oluşturucu: tüm metinler textContent ile basılır (XSS önlemi).
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else if (k === 'checked' || k === 'disabled' || k === 'value') node[k] = v;
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  const fmtTL = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const formatPrice = (k) => fmtTL.format(k / 100);
  // Giriş kutusunda gösterilecek biçim: 45000 → "450", 45050 → "450,50"
  const priceToInput = (k) => (k % 100 === 0 ? String(k / 100) : (k / 100).toFixed(2).replace('.', ','));
  // Kullanıcı girişini kuruşa çevirir; geçersizse null
  function inputToPrice(v) {
    let s = String(v).trim().replace(/\s|₺|TL/gi, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    return Math.round(Number(s) * 100);
  }

  function toast(msg, type = 'ok') {
    const t = el('div', { class: 'toast' + (type === 'error' ? ' error' : ''), text: msg, role: type === 'error' ? 'alert' : 'status' });
    $('#toasts').append(t);
    setTimeout(() => t.remove(), type === 'error' ? 4500 : 2200);
  }

  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  async function api(method, path, body) {
    const opts = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch('/api/admin' + path, opts);
    } catch {
      throw new ApiError(0, 'Bağlantı hatası. İnternet bağlantınızı kontrol edin.');
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/login') {
      showAuth('login', data.error || 'Oturum süresi doldu.');
      throw new ApiError(401, data.error || 'Oturum süresi doldu.');
    }
    if (!res.ok) throw new ApiError(res.status, data.error || 'İşlem başarısız.');
    return data;
  }

  // Hata mesajını bildirime çeviren sarmalayıcı
  async function run(fn, okMsg) {
    try {
      const r = await fn();
      if (okMsg) toast(okMsg);
      return r;
    } catch (e) {
      if (e.status !== 401) toast(e.message || 'İşlem başarısız.', 'error');
      return undefined;
    }
  }

  function confirmDialog({ title, text, okText = 'Sil', danger = true }) {
    const dlg = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    const ok = $('#confirm-ok');
    ok.textContent = okText;
    ok.className = 'btn ' + (danger ? 'btn-danger' : 'btn-primary');
    dlg.returnValue = '';
    dlg.showModal();
    return new Promise((resolve) => {
      dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    });
  }

  /* ---------------------------------------------------------------- */
  /* Durum                                                             */
  /* ---------------------------------------------------------------- */

  const state = {
    categories: [],
    products: [],
    settings: {},
    tab: 'products',
    search: '',
    filter: '',
    selected: new Set(),   // Toplu fiyat için seçili ürünler
    priceDraft: new Map(),   // Fiyatlar sekmesi, tek fiyatlı ürünler: id → kuruş
    portionDraft: new Map(), // Fiyatlar sekmesi, porsiyonlu ürünler: id → [kuruş | undefined, ...]
  };

  const catById = (id) => state.categories.find((c) => c.id === id);
  const productsOf = (catId) =>
    state.products.filter((p) => p.category_id === catId).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);

  const hasPortions = (p) => Array.isArray(p.portions) && p.portions.length > 0;
  const priceSummary = (p) =>
    hasPortions(p) ? p.portions.map((o) => `${o.name} ${formatPrice(o.price)}`).join(' · ') : formatPrice(p.price);

  // Porsiyon fiyatları için küçük giriş kutuları (etiket + kutu)
  function portionInputs(p, values, onInput, onCommit) {
    return el('div', { class: 'portion-inputs' }, ...p.portions.map((o, i) => {
      const input = el('input', {
        class: 'input price-input', inputmode: 'decimal', value: priceToInput(values?.[i] ?? o.price),
        'aria-label': `${p.name} – ${o.name} fiyatı`,
      });
      if (onInput) input.addEventListener('input', () => onInput(i, input));
      if (onCommit) input.addEventListener('change', () => onCommit(i, input));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
      return el('label', { class: 'portion-input' }, el('span', { text: o.name }), input, el('span', { class: 'cur', text: '₺' }));
    }));
  }

  async function loadData() {
    const data = await api('GET', '/data');
    state.categories = data.categories;
    state.products = data.products;
    state.settings = data.settings;
    for (const id of [...state.selected]) if (!state.products.some((p) => p.id === id)) state.selected.delete(id);
    renderAll();
  }

  /* ---------------------------------------------------------------- */
  /* Giriş / kurulum                                                   */
  /* ---------------------------------------------------------------- */

  function showAuth(mode, msg = '') {
    $('#app-view').hidden = true;
    $('#auth-view').hidden = false;
    $('#login-form').hidden = mode !== 'login';
    $('#setup-form').hidden = mode !== 'setup';
    $('#auth-msg').textContent = msg;
    const first = $(mode === 'login' ? '#login-form input' : '#setup-form input');
    if (first) setTimeout(() => first.focus(), 50);
  }

  async function showApp() {
    $('#auth-view').hidden = true;
    $('#app-view').hidden = false;
    await run(loadData);
    switchTab(location.hash.slice(1) || state.tab);
  }

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = form.querySelector('button');
    btn.disabled = true;
    $('#auth-msg').textContent = '';
    try {
      await api('POST', '/login', { password: form.password.value });
      form.reset();
      await showApp();
    } catch (err) {
      $('#auth-msg').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (form.password.value !== form.password2.value) {
      $('#auth-msg').textContent = 'Şifreler eşleşmiyor.';
      return;
    }
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      await api('POST', '/setup', { setup_key: form.setup_key.value, password: form.password.value });
      form.reset();
      toast('Şifre belirlendi. Hoş geldiniz!');
      await showApp();
    } catch (err) {
      $('#auth-msg').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  $('#logout-btn').addEventListener('click', async () => {
    await api('POST', '/logout', {}).catch(() => {});
    showAuth('login', '');
  });

  /* ---------------------------------------------------------------- */
  /* Sekmeler                                                          */
  /* ---------------------------------------------------------------- */

  const TABS = ['products', 'categories', 'prices', 'preview', 'settings'];

  function switchTab(tab) {
    if (!TABS.includes(tab)) tab = 'products';
    state.tab = tab;
    for (const b of $$('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    for (const p of $$('.panel')) p.hidden = p.dataset.panel !== tab;
    if (history.replaceState) history.replaceState(null, '', '#' + tab);
    if (tab === 'preview') reloadPreview();
    if (tab === 'settings') renderQr();
    updateSaveBar();
  }
  for (const b of $$('.tab')) b.addEventListener('click', () => switchTab(b.dataset.tab));

  function renderAll() {
    $('#brand-name').textContent = state.settings.restaurant_name || 'Ortaklar Kebap';
    renderCategorySelects();
    renderProducts();
    renderCategories();
    renderPrices();
    renderSettings();
  }

  /* ---------------------------------------------------------------- */
  /* Ürünler                                                           */
  /* ---------------------------------------------------------------- */

  function categoryOptions(selectedId) {
    return state.categories.map((c) => el('option', { value: String(c.id), text: c.name, selected: c.id === selectedId }));
  }

  function renderCategorySelects() {
    const addSel = $('#product-add-form select[name="category_id"]');
    const prev = Number(addSel.value) || state.categories[0]?.id;
    addSel.replaceChildren(...categoryOptions(prev));
    if (catById(prev)) addSel.value = String(prev);

    const filter = $('#product-filter');
    filter.replaceChildren(el('option', { value: '', text: 'Tüm kategoriler' }), ...categoryOptions());
    filter.value = state.filter && catById(Number(state.filter)) ? state.filter : '';
  }

  $('#product-search').addEventListener('input', (e) => { state.search = e.target.value; renderProducts(); });
  $('#product-filter').addEventListener('change', (e) => { state.filter = e.target.value; renderProducts(); });

  function normalize(s) { return s.toLocaleLowerCase('tr-TR'); }

  function renderProducts() {
    const list = $('#product-list');
    if (!state.categories.length) {
      list.replaceChildren(el('p', { class: 'empty', text: 'Önce “Kategoriler” sekmesinden bir kategori ekleyin.' }));
      return;
    }
    const q = normalize(state.search.trim());
    const groups = [];
    for (const cat of state.categories) {
      if (state.filter && String(cat.id) !== state.filter) continue;
      const all = productsOf(cat.id);
      const items = q ? all.filter((p) => normalize(p.name).includes(q) || normalize(p.description).includes(q)) : all;
      if (q && !items.length) continue;
      const g = el('div', { class: 'group' },
        el('div', { class: 'group-head' },
          el('span', { class: 'group-title', text: cat.name }),
          el('span', { class: 'group-count', text: `${all.length} ürün` })
        )
      );
      if (!items.length) g.append(el('p', { class: 'empty', text: 'Bu kategoride ürün yok.' }));
      items.forEach((p) => g.append(productRow(p, all)));
      groups.push(g);
    }
    list.replaceChildren(...(groups.length ? groups : [el('p', { class: 'empty', text: 'Eşleşen ürün bulunamadı.' })]));
  }

  function productRow(p, siblings) {
    const idx = siblings.indexOf(p);
    const off = !p.is_active || p.is_sold_out;

    const price = el('input', {
      class: 'input price-input', inputmode: 'decimal', value: priceToInput(p.price),
      'aria-label': `${p.name} fiyatı`,
    });
    const commitPrice = async () => {
      const k = inputToPrice(price.value);
      if (k === null) { toast('Geçerli bir fiyat girin (ör. 450 veya 450,50).', 'error'); price.value = priceToInput(p.price); return; }
      if (k === p.price) return;
      price.classList.add('saving');
      const r = await run(() => api('PUT', `/products/${p.id}`, { price: k }));
      price.classList.remove('saving');
      if (r) {
        Object.assign(p, r.product);
        price.value = priceToInput(p.price);
        price.classList.add('saved');
        setTimeout(() => price.classList.remove('saved'), 1200);
        toast(`${p.name}: ${formatPrice(p.price)}`);
        renderPrices();
      } else {
        price.value = priceToInput(p.price);
      }
    };
    price.addEventListener('change', commitPrice);
    price.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); price.blur(); } });

    // Porsiyonlu ürün: her porsiyonun fiyatı ayrı kutuda, kutudan çıkınca kaydedilir
    const commitPortion = async (i, input) => {
      const k = inputToPrice(input.value);
      if (k === null) { toast('Geçerli bir fiyat girin (ör. 450 veya 450,50).', 'error'); input.value = priceToInput(p.portions[i].price); return; }
      if (k === p.portions[i].price) return;
      const portions = p.portions.map((o, j) => ({ name: o.name, price: j === i ? k : o.price }));
      input.classList.add('saving');
      const r = await run(() => api('PUT', `/products/${p.id}`, { portions }));
      input.classList.remove('saving');
      if (r) {
        Object.assign(p, r.product);
        input.classList.add('saved');
        setTimeout(() => input.classList.remove('saved'), 1200);
        toast(`${p.name} – ${p.portions[i].name}: ${formatPrice(p.portions[i].price)}`);
        state.portionDraft.delete(p.id);
        renderPrices();
      } else {
        input.value = priceToInput(p.portions[i].price);
      }
    };
    const priceBox = hasPortions(p)
      ? portionInputs(p, null, null, commitPortion)
      : el('div', { class: 'price-wrap' }, price, el('span', { class: 'cur', text: '₺' }));

    const toggle = (label, field, extraClass) => {
      const input = el('input', { type: 'checkbox', checked: p[field] });
      input.addEventListener('change', async () => {
        const r = await run(() => api('PUT', `/products/${p.id}`, { [field]: input.checked }));
        if (r) {
          Object.assign(p, r.product);
          const msg = field === 'is_active'
            ? (p.is_active ? `${p.name} menüde gösteriliyor` : `${p.name} menüden kaldırıldı (pasif)`)
            : (p.is_sold_out ? `${p.name} tükendi olarak işaretlendi` : `${p.name} tekrar satışta`);
          toast(msg);
        }
        renderProducts();
        renderPrices();
      });
      return el('label', { class: 'switch' + (extraClass ? ' ' + extraClass : '') }, input, el('span', { class: 'track' }), el('span', { text: label }));
    };

    return el('div', { class: 'prod' + (off ? ' is-off' : '') },
      el('div', { class: 'prod-info-wrap' },
        el('button', {
          class: 'prod-thumb' + (p.image_key ? ' has-img' : ''), type: 'button',
          title: p.image_key ? 'Görseli değiştir' : 'Görsel ekle', 'aria-label': `${p.name} görseli`,
          onclick: () => openEdit(p),
        }, p.image_key ? el('img', { src: `/img/${p.image_key}/thumb.jpg`, alt: '', loading: 'lazy' }) : '+ Görsel'),
        el('div', { class: 'prod-info' },
          el('div', { class: 'prod-name' }, p.name,
            el('span', { class: 'badges' },
              !p.is_active ? el('span', { class: 'badge off', text: 'Pasif' }) : null,
              p.is_sold_out ? el('span', { class: 'badge sold', text: 'Tükendi' }) : null
            )
          ),
          p.description ? el('div', { class: 'prod-desc', text: p.description }) : null
        )
      ),
      priceBox,
      el('div', { class: 'prod-controls' },
        el('div', { class: 'toggles' }, toggle('Menüde', 'is_active'), toggle('Tükendi', 'is_sold_out', 'sold')),
        el('div', { class: 'actions' },
          el('button', { class: 'icon-btn', type: 'button', title: 'Yukarı taşı', 'aria-label': 'Yukarı taşı', disabled: idx <= 0 || Boolean(state.search), onclick: () => moveProduct(p, -1), text: '↑' }),
          el('button', { class: 'icon-btn', type: 'button', title: 'Aşağı taşı', 'aria-label': 'Aşağı taşı', disabled: idx >= siblings.length - 1 || Boolean(state.search), onclick: () => moveProduct(p, 1), text: '↓' }),
          el('button', { class: 'icon-btn', type: 'button', title: 'Düzenle', 'aria-label': 'Düzenle', onclick: () => openEdit(p), text: '✎' }),
          el('button', { class: 'icon-btn danger', type: 'button', title: 'Sil', 'aria-label': 'Sil', onclick: () => removeProduct(p), text: '✕' })
        )
      )
    );
  }

  async function moveProduct(p, dir) {
    const list = productsOf(p.category_id);
    const i = list.indexOf(p);
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((item, k) => (item.sort_order = k + 1));
    renderProducts();
    const r = await run(() => api('POST', '/products/reorder', { ids: list.map((x) => x.id) }));
    if (!r) await run(loadData);
  }

  async function removeProduct(p) {
    const ok = await confirmDialog({
      title: 'Ürün silinsin mi?',
      text: `“${p.name}” kalıcı olarak silinecek. Bu işlem geri alınamaz.\n\nGeçici olarak gizlemek isterseniz “Menüde” anahtarını kapatabilirsiniz.`,
    });
    if (!ok) return;
    const r = await run(() => api('DELETE', `/products/${p.id}`), 'Ürün silindi');
    if (r) {
      state.products = state.products.filter((x) => x.id !== p.id);
      state.selected.delete(p.id);
      state.priceDraft.delete(p.id);
      state.portionDraft.delete(p.id);
      renderProducts();
      renderPrices();
      renderCategories();
    }
  }

  $('#product-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const price = inputToPrice(f.price.value);
    if (price === null) { toast('Geçerli bir fiyat girin (ör. 450 veya 450,50).', 'error'); f.price.focus(); return; }
    const btn = f.querySelector('button[type="submit"]');
    btn.disabled = true;
    const r = await run(() => api('POST', '/products', {
      name: f.name.value, price, category_id: Number(f.category_id.value), description: f.description.value,
    }));
    btn.disabled = false;
    if (r) {
      state.products.push(r.product);
      toast(`${r.product.name} eklendi`);
      f.name.value = ''; f.price.value = ''; f.description.value = '';
      f.name.focus();
      renderProducts(); renderPrices(); renderCategories();
    }
  });

  // Düzenleme penceresi
  let editing = null;
  // Düzenleme penceresindeki porsiyon satırları
  function portionEditorRow(name = '', price = '') {
    const nameIn = el('input', { class: 'input', maxlength: '30', placeholder: 'ör. 1,5 Porsiyon', value: name, 'aria-label': 'Porsiyon adı' });
    const priceIn = el('input', { class: 'input price-input', inputmode: 'decimal', placeholder: 'Fiyat', value: price, 'aria-label': 'Porsiyon fiyatı' });
    const row = el('div', { class: 'portion-edit-row' }, nameIn, priceIn, el('span', { class: 'cur', text: '₺' }),
      el('button', { class: 'icon-btn danger', type: 'button', 'aria-label': 'Porsiyonu kaldır', title: 'Kaldır', text: '✕',
        onclick: () => { row.remove(); syncPortionEditor(); } })
    );
    return row;
  }
  function syncPortionEditor() {
    const has = $('#edit-portions').children.length > 0;
    $('#edit-price-field').hidden = has;
    $('#edit-form').price.required = !has;
  }
  $('#portion-add').addEventListener('click', () => {
    const row = portionEditorRow();
    $('#edit-portions').append(row);
    syncPortionEditor();
    row.querySelector('input').focus();
  });
  $('#portion-preset').addEventListener('click', () => {
    const box = $('#edit-portions');
    const base = inputToPrice($('#edit-form').price.value);
    const first = box.children.length === 0 && base !== null ? priceToInput(base) : '';
    // Mevcut tek fiyat "1 Porsiyon" olarak taşınır
    box.append(portionEditorRow('Yarım Porsiyon'), portionEditorRow('1 Porsiyon', first), portionEditorRow('1,5 Porsiyon'));
    syncPortionEditor();
    box.querySelector('input.price-input').focus();
  });
  function readPortionEditor() {
    const rows = [...$('#edit-portions').children];
    const out = [];
    for (const r of rows) {
      const [nameIn, priceIn] = r.querySelectorAll('input');
      const name = nameIn.value.trim();
      const k = inputToPrice(priceIn.value);
      if (!name && !priceIn.value.trim()) continue; // tamamen boş satırı yok say
      if (!name) { nameIn.focus(); throw new Error('Porsiyon adı boş olamaz.'); }
      if (k === null) { priceIn.focus(); throw new Error(`“${name}” için geçerli bir fiyat girin.`); }
      out.push({ name, price: k });
    }
    return out;
  }

  function openEdit(p) {
    editing = p;
    const f = $('#edit-form');
    f.name.value = p.name;
    f.price.value = priceToInput(p.price);
    $('#edit-portions').replaceChildren(...(p.portions || []).map((o) => portionEditorRow(o.name, priceToInput(o.price))));
    syncPortionEditor();
    f.category_id.replaceChildren(...categoryOptions(p.category_id));
    f.category_id.value = String(p.category_id);
    f.description.value = p.description || '';
    renderImageSection();
    $('#edit-dialog').showModal();
    f.name.focus();
  }

  /* ---------------------------------------------------------------- */
  /* Ürün görseli: seç → kadrajla → 3 boyutta JPEG üret → yükle         */
  /* ---------------------------------------------------------------- */

  const OUT = { full: [2000, 1400, 0.9], display: [1200, 840, 0.86], thumb: [400, 280, 0.82] };
  const FRAME_RATIO = 1400 / 2000; // 10:7
  const MIN_SOURCE_W = 1000;       // Yemeksepeti alt sınırı (~1000 × 731)
  const MIN_FULL_BYTES = 250 * 1024;

  const slug = (s) => s.toLocaleLowerCase('tr-TR')
    .replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'urun';

  function renderImageSection() {
    const p = editing;
    const box = $('#edit-img-preview');
    if (p.image_key) box.replaceChildren(el('img', { src: `/img/${p.image_key}/display.jpg`, alt: p.name }));
    else box.replaceChildren(el('span', { text: 'Görsel yok' }));
    $('#img-pick').textContent = p.image_key ? 'Görseli değiştir' : 'Görsel seç';
    $('#img-remove').hidden = !p.image_key;
    const dl = $('#img-download');
    dl.hidden = !p.image_key;
    if (p.image_key) { dl.href = `/img/${p.image_key}/full.jpg`; dl.setAttribute('download', `${slug(p.name)}.jpg`); }
  }

  function afterImageChange(product) {
    Object.assign(editing, product);
    renderImageSection();
    renderProducts();
  }

  $('#img-pick').addEventListener('click', () => { $('#img-file').value = ''; $('#img-file').click(); });
  $('#img-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    let bmp;
    try {
      bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      try { bmp = await loadViaImg(file); } catch {
        toast('Bu görsel açılamadı. JPG veya PNG formatında bir fotoğraf deneyin.', 'error');
        return;
      }
    }
    openCropper(bmp);
  });

  function loadViaImg(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error()); };
      img.src = url;
    });
  }

  $('#img-remove').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Görsel kaldırılsın mı?', text: `“${editing.name}” ürününün görseli silinecek.` });
    if (!ok) return;
    const r = await run(() => api('DELETE', `/products/${editing.id}/image`), 'Görsel kaldırıldı');
    if (r) afterImageChange(r.product);
  });

  // --- Kadrajlama ---
  const crop = { src: null, sw: 0, sh: 0, base: 1, zoom: 1, x: 0, y: 0, fw: 0, fh: 0 };
  const cropCanvas = $('#crop-canvas');

  function openCropper(src) {
    crop.src = src;
    crop.sw = src.width; crop.sh = src.height;
    crop.zoom = 1;
    $('#crop-zoom').value = '1';
    $('#crop-dialog').showModal();
    requestAnimationFrame(() => {
      layoutCrop();
      // Ortala
      const s = crop.base;
      crop.x = (crop.fw - crop.sw * s) / 2;
      crop.y = (crop.fh - crop.sh * s) / 2;
      drawCrop();
    });
  }

  function layoutCrop() {
    const rect = $('#crop-frame').getBoundingClientRect();
    crop.fw = rect.width; crop.fh = rect.width * FRAME_RATIO;
    const dpr = window.devicePixelRatio || 1;
    cropCanvas.width = Math.round(crop.fw * dpr);
    cropCanvas.height = Math.round(crop.fh * dpr);
    crop.base = Math.max(crop.fw / crop.sw, crop.fh / crop.sh); // çerçeveyi tamamen kaplayacak ölçek
  }

  function clampCrop() {
    const s = crop.base * crop.zoom;
    crop.x = Math.min(0, Math.max(crop.fw - crop.sw * s, crop.x));
    crop.y = Math.min(0, Math.max(crop.fh - crop.sh * s, crop.y));
  }

  function drawCrop() {
    clampCrop();
    const ctx = cropCanvas.getContext('2d');
    const dpr = cropCanvas.width / crop.fw;
    const s = crop.base * crop.zoom;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#222';
    ctx.fillRect(0, 0, crop.fw, crop.fh);
    ctx.drawImage(crop.src, crop.x, crop.y, crop.sw * s, crop.sh * s);
    // Kaynakta kullanılacak genişlik düşükse uyar
    const usedW = crop.fw / s;
    const warn = $('#crop-warn');
    warn.hidden = usedW >= MIN_SOURCE_W;
    warn.textContent = `Seçilen alan düşük çözünürlüklü (${Math.round(usedW)} px genişlik). Menüde kullanılabilir ama Yemeksepeti en az 1000 px istiyor; daha az yakınlaştırın veya daha büyük bir fotoğraf seçin.`;
  }

  function zoomTo(z, cx = crop.fw / 2, cy = crop.fh / 2) {
    const old = crop.base * crop.zoom;
    crop.zoom = Math.min(4, Math.max(1, z));
    const now = crop.base * crop.zoom;
    // Verilen noktayı sabit tutarak yakınlaştır
    crop.x = cx - ((cx - crop.x) * now) / old;
    crop.y = cy - ((cy - crop.y) * now) / old;
    $('#crop-zoom').value = String(crop.zoom);
    drawCrop();
  }

  $('#crop-zoom').addEventListener('input', (e) => zoomTo(Number(e.target.value)));
  const frame = $('#crop-frame');
  const pointers = new Map();
  let pinchStart = null;
  frame.addEventListener('pointerdown', (e) => {
    frame.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchStart = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: crop.zoom };
    }
  });
  frame.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinchStart) {
      const [a, b] = [...pointers.values()];
      const rect = frame.getBoundingClientRect();
      zoomTo(pinchStart.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinchStart.d),
        (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top);
    } else if (pointers.size === 1) {
      crop.x += e.clientX - prev.x;
      crop.y += e.clientY - prev.y;
      drawCrop();
    }
  });
  const endPointer = (e) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinchStart = null; };
  frame.addEventListener('pointerup', endPointer);
  frame.addEventListener('pointercancel', endPointer);
  frame.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = frame.getBoundingClientRect();
    zoomTo(crop.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08), e.clientX - rect.left, e.clientY - rect.top);
  }, { passive: false });
  window.addEventListener('resize', () => {
    if (!$('#crop-dialog').open) return;
    const oldFw = crop.fw;
    layoutCrop();
    const k = crop.fw / oldFw;
    crop.x *= k; crop.y *= k;
    drawCrop();
  });

  $('#crop-cancel').addEventListener('click', () => $('#crop-dialog').close());
  $('#crop-dialog').addEventListener('close', () => { if (crop.src && crop.src.close) crop.src.close(); crop.src = null; });

  function canvasToJpeg(canvas, quality) {
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Görsel oluşturulamadı.'))), 'image/jpeg', quality));
  }

  // Büyük oranlı küçültmede kaliteyi korumak için adım adım (en fazla yarıya) küçült
  function resizeStepwise(source, sx, sy, sw, sh, tw, th) {
    let cur = source, cx = sx, cy = sy, cw = sw, ch = sh;
    while (cw / 2 > tw && ch / 2 > th) {
      const c = document.createElement('canvas');
      c.width = Math.round(cw / 2); c.height = Math.round(ch / 2);
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(cur, cx, cy, cw, ch, 0, 0, c.width, c.height);
      cur = c; cx = 0; cy = 0; cw = c.width; ch = c.height;
    }
    const out = document.createElement('canvas');
    out.width = tw; out.height = th;
    const g = out.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.fillStyle = '#fff';
    g.fillRect(0, 0, tw, th); // şeffaf PNG'lerde beyaz zemin
    g.drawImage(cur, cx, cy, cw, ch, 0, 0, tw, th);
    return out;
  }

  $('#crop-save').addEventListener('click', async () => {
    if (!crop.src || !editing) return;
    const btn = $('#crop-save');
    btn.disabled = true;
    btn.textContent = 'Kaydediliyor…';
    try {
      clampCrop();
      const s = crop.base * crop.zoom;
      const sx = -crop.x / s, sy = -crop.y / s, sw = crop.fw / s, sh = crop.fh / s;
      const full = resizeStepwise(crop.src, sx, sy, sw, sh, OUT.full[0], OUT.full[1]);
      const display = resizeStepwise(full, 0, 0, full.width, full.height, OUT.display[0], OUT.display[1]);
      const thumb = resizeStepwise(display, 0, 0, display.width, display.height, OUT.thumb[0], OUT.thumb[1]);
      const fd = new FormData();
      // Yemeksepeti'nin en az ~200 KB istediği bildiriliyor: çok sade fotoğraflarda kaliteyi artırarak bu sınırı geç
      let fullBlob = await canvasToJpeg(full, OUT.full[2]);
      for (const q of [0.95, 0.98, 1]) {
        if (fullBlob.size >= MIN_FULL_BYTES) break;
        fullBlob = await canvasToJpeg(full, q);
      }
      fd.append('full', fullBlob, 'full.jpg');
      fd.append('display', await canvasToJpeg(display, OUT.display[2]), 'display.jpg');
      fd.append('thumb', await canvasToJpeg(thumb, OUT.thumb[2]), 'thumb.jpg');
      const res = await fetch(`/api/admin/products/${editing.id}/image`, { method: 'POST', body: fd, credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) { $('#crop-dialog').close(); $('#edit-dialog').close(); showAuth('login', data.error || 'Oturum süresi doldu.'); return; }
      if (!res.ok) throw new Error(data.error || 'Görsel yüklenemedi.');
      $('#crop-dialog').close();
      afterImageChange(data.product);
      toast('Görsel kaydedildi');
    } catch (err) {
      toast(err.message || 'Görsel yüklenemedi.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Görseli kaydet';
    }
  });
  $('#edit-cancel').addEventListener('click', () => $('#edit-dialog').close());
  $('#edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editing) return;
    const f = e.currentTarget;
    let portions;
    try { portions = readPortionEditor(); } catch (err) { toast(err.message, 'error'); return; }
    const body = { name: f.name.value, category_id: Number(f.category_id.value), description: f.description.value, portions };
    if (!portions.length) {
      const price = inputToPrice(f.price.value);
      if (price === null) { toast('Geçerli bir fiyat girin.', 'error'); return; }
      body.price = price;
    }
    const r = await run(() => api('PUT', `/products/${editing.id}`, body), 'Ürün güncellendi');
    if (r) {
      Object.assign(editing, r.product);
      state.priceDraft.delete(editing.id);
      state.portionDraft.delete(editing.id);
      $('#edit-dialog').close();
      renderProducts(); renderPrices(); renderCategories();
    }
  });

  /* ---------------------------------------------------------------- */
  /* Kategoriler                                                       */
  /* ---------------------------------------------------------------- */

  function renderCategories() {
    const ul = $('#category-list');
    if (!state.categories.length) {
      ul.replaceChildren(el('li', { class: 'empty', text: 'Henüz kategori yok.' }));
      return;
    }
    ul.replaceChildren(...state.categories.map((c, i) => {
      const input = el('input', { class: 'input', value: c.name, maxlength: '50', 'aria-label': 'Kategori adı' });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
      input.addEventListener('change', async () => {
        const name = input.value.trim();
        if (!name) { input.value = c.name; toast('Kategori adı boş olamaz.', 'error'); return; }
        const r = await run(() => api('PUT', `/categories/${c.id}`, { name }), 'Kategori adı güncellendi');
        if (r) { Object.assign(c, r.category); renderCategorySelects(); renderProducts(); renderPrices(); }
        else input.value = c.name;
      });
      const count = state.products.filter((p) => p.category_id === c.id).length;
      return el('li', { class: 'cat-item' },
        input,
        el('span', { class: 'cnt', text: `${count} ürün` }),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Yukarı taşı', title: 'Yukarı taşı', disabled: i === 0, onclick: () => moveCategory(i, -1), text: '↑' }),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Aşağı taşı', title: 'Aşağı taşı', disabled: i === state.categories.length - 1, onclick: () => moveCategory(i, 1), text: '↓' }),
        el('button', { class: 'icon-btn danger', type: 'button', 'aria-label': 'Sil', title: 'Sil', onclick: () => removeCategory(c, count), text: '✕' })
      );
    }));
  }

  async function moveCategory(i, dir) {
    const j = i + dir;
    const list = state.categories;
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((c, k) => (c.sort_order = k + 1));
    renderCategories(); renderCategorySelects(); renderProducts(); renderPrices();
    const r = await run(() => api('POST', '/categories/reorder', { ids: list.map((c) => c.id) }));
    if (!r) await run(loadData);
  }

  async function removeCategory(c, count) {
    const ok = await confirmDialog({
      title: 'Kategori silinsin mi?',
      text: count
        ? `“${c.name}” kategorisi ve içindeki ${count} ürün kalıcı olarak silinecek. Bu işlem geri alınamaz.`
        : `“${c.name}” kategorisi kalıcı olarak silinecek.`,
    });
    if (!ok) return;
    const r = await run(() => api('DELETE', `/categories/${c.id}`), 'Kategori silindi');
    if (r) await run(loadData);
  }

  $('#category-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const r = await run(() => api('POST', '/categories', { name: f.name.value }));
    if (r) {
      state.categories.push(r.category);
      toast(`${r.category.name} eklendi`);
      f.reset();
      renderCategories(); renderCategorySelects(); renderProducts(); renderPrices();
    }
  });

  /* ---------------------------------------------------------------- */
  /* Fiyatlar                                                          */
  /* ---------------------------------------------------------------- */

  function bulkParams() {
    const pct = Number(String($('#bulk-percent').value).replace(',', '.'));
    const unit = { none: 1, '1': 100, '5': 500, '10': 1000 }[$('#bulk-rounding').value];
    return { pct, unit, valid: Number.isFinite(pct) && pct !== 0 && pct >= -90 && pct <= 500 };
  }
  const applyPct = (k, pct, unit) => Math.max(0, Math.round((k * (100 + pct)) / 100 / unit) * unit);

  function renderPrices() {
    const wrap = $('#price-list');
    const { pct, unit, valid } = bulkParams();
    const groups = state.categories.map((cat) => {
      const items = productsOf(cat.id);
      const allSel = items.length > 0 && items.every((p) => state.selected.has(p.id));
      const catBox = el('input', { type: 'checkbox', checked: allSel, disabled: !items.length, 'aria-label': `${cat.name} tümünü seç` });
      catBox.addEventListener('change', () => {
        items.forEach((p) => (catBox.checked ? state.selected.add(p.id) : state.selected.delete(p.id)));
        renderPrices();
      });
      const g = el('div', { class: 'group' },
        el('div', { class: 'group-head' },
          el('label', null, catBox, el('span', { class: 'group-title', text: cat.name })),
          el('span', { class: 'group-count', text: `${items.length} ürün` })
        )
      );
      for (const p of items) {
        const box = el('input', { type: 'checkbox', checked: state.selected.has(p.id), 'aria-label': `${p.name} seç` });
        box.addEventListener('change', () => { box.checked ? state.selected.add(p.id) : state.selected.delete(p.id); renderPrices(); });
        const isDirty = () => state.priceDraft.has(p.id) || state.portionDraft.has(p.id);
        let priceBox;
        if (hasPortions(p)) {
          priceBox = portionInputs(p, state.portionDraft.get(p.id), (i, inp) => {
            const k = inputToPrice(inp.value);
            const d = [...(state.portionDraft.get(p.id) || [])];
            d[i] = k !== null && k !== p.portions[i].price ? k : undefined;
            if (d.some((v) => v !== undefined)) state.portionDraft.set(p.id, d);
            else state.portionDraft.delete(p.id);
            row.classList.toggle('dirty', isDirty());
            updateSaveBar();
          });
        } else {
          const draft = state.priceDraft.get(p.id);
          const input = el('input', { class: 'input price-input', inputmode: 'decimal', value: priceToInput(draft ?? p.price), 'aria-label': `${p.name} fiyatı` });
          input.addEventListener('input', () => {
            const k = inputToPrice(input.value);
            if (k !== null && k !== p.price) state.priceDraft.set(p.id, k);
            else state.priceDraft.delete(p.id);
            row.classList.toggle('dirty', isDirty());
            updateSaveBar();
          });
          input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); savePriceDraft(); } });
          priceBox = el('div', { class: 'price-wrap' }, input, el('span', { class: 'cur', text: '₺' }));
        }
        const showPreview = valid && state.selected.has(p.id);
        const preview = hasPortions(p)
          ? p.portions.map((o) => formatPrice(applyPct(o.price, pct, unit))).join(' · ')
          : formatPrice(applyPct(p.price, pct, unit));
        const row = el('div', { class: 'price-row' + (isDirty() ? ' dirty' : '') },
          box,
          el('div', { class: 'nm' }, p.name,
            el('small', null,
              !p.is_active ? 'Pasif · ' : '',
              p.is_sold_out ? 'Tükendi · ' : '',
              hasPortions(p) ? `${p.portions.length} porsiyon` : 'Şu an ' + formatPrice(p.price),
              showPreview ? el('span', { class: 'preview', text: ' → ' + preview }) : null
            )
          ),
          priceBox
        );
        g.append(row);
      }
      if (!items.length) g.append(el('p', { class: 'empty', text: 'Bu kategoride ürün yok.' }));
      return g;
    });
    wrap.replaceChildren(...(groups.length ? groups : [el('p', { class: 'empty', text: 'Henüz ürün yok.' })]));
    $('#select-count').textContent = `${state.selected.size} ürün seçili`;
    updateSaveBar();
  }

  function updateSaveBar() {
    const n = state.priceDraft.size + state.portionDraft.size;
    $('#price-savebar').hidden = !(n > 0 && state.tab === 'prices');
    $('#price-dirty-count').textContent = `${n} üründe kaydedilmemiş fiyat değişikliği var`;
  }

  async function savePriceDraft() {
    if (!state.priceDraft.size && !state.portionDraft.size) return;
    const items = [...state.priceDraft].map(([id, price]) => ({ id, price }));
    for (const [id, d] of state.portionDraft) {
      const p = state.products.find((x) => x.id === id);
      if (p) items.push({ id, portions: p.portions.map((o, i) => ({ name: o.name, price: d[i] ?? o.price })) });
    }
    const btn = $('#price-save');
    btn.disabled = true;
    const r = await run(() => api('POST', '/prices/batch', { items }), `${items.length} üründe fiyat güncellendi`);
    btn.disabled = false;
    if (r) {
      for (const it of items) {
        const p = state.products.find((x) => x.id === it.id);
        if (!p) continue;
        if (it.portions) { p.portions = it.portions; p.price = it.portions[0].price; } else p.price = it.price;
      }
      state.priceDraft.clear();
      state.portionDraft.clear();
      renderPrices(); renderProducts();
    }
  }

  $('#price-save').addEventListener('click', savePriceDraft);
  $('#price-discard').addEventListener('click', () => { state.priceDraft.clear(); state.portionDraft.clear(); renderPrices(); });
  $('#select-all').addEventListener('click', () => { state.products.forEach((p) => state.selected.add(p.id)); renderPrices(); });
  $('#select-none').addEventListener('click', () => { state.selected.clear(); renderPrices(); });
  $('#bulk-percent').addEventListener('input', renderPricesKeepFocus);
  $('#bulk-rounding').addEventListener('change', renderPrices);

  function renderPricesKeepFocus() {
    const active = document.activeElement;
    renderPrices();
    if (active && active.id) $('#' + active.id)?.focus();
  }

  $('#bulk-apply').addEventListener('click', async () => {
    const { pct, unit, valid } = bulkParams();
    if (!state.selected.size) { toast('Önce ürün seçin.', 'error'); return; }
    if (!valid) { toast('Yüzde değeri -90 ile 500 arasında ve sıfırdan farklı olmalı.', 'error'); return; }
    if (state.priceDraft.size || state.portionDraft.size) { toast('Önce kaydedilmemiş fiyat değişikliklerini kaydedin veya vazgeçin.', 'error'); return; }
    const sample = state.products.find((p) => state.selected.has(p.id));
    const ok = await confirmDialog({
      title: 'Toplu fiyat güncellensin mi?',
      text: `${state.selected.size} ürünün fiyatı %${pct > 0 ? '+' : ''}${String(pct).replace('.', ',')} değiştirilecek.` +
        (sample ? `\nÖrnek: ${sample.name} ${hasPortions(sample) ? formatPrice(sample.portions[0].price) : formatPrice(sample.price)} → ${formatPrice(applyPct(hasPortions(sample) ? sample.portions[0].price : sample.price, pct, unit))}` : '') +
        (state.products.some((p) => state.selected.has(p.id) && hasPortions(p)) ? '\nPorsiyonlu ürünlerde tüm porsiyon fiyatları değişir.' : ''),
      okText: 'Uygula',
      danger: false,
    });
    if (!ok) return;
    const r = await run(() => api('POST', '/prices/bulk', {
      ids: [...state.selected], percent: pct, rounding: $('#bulk-rounding').value,
    }), `${state.selected.size} ürünün fiyatı güncellendi`);
    if (r) {
      for (const u of r.updated) {
        const p = state.products.find((x) => x.id === u.id);
        if (p) { p.price = u.price; p.portions = u.portions; }
      }
      $('#bulk-percent').value = '';
      state.selected.clear();
      renderPrices(); renderProducts();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (state.priceDraft.size || state.portionDraft.size) { e.preventDefault(); e.returnValue = ''; }
  });

  /* ---------------------------------------------------------------- */
  /* Önizleme                                                          */
  /* ---------------------------------------------------------------- */

  function reloadPreview() {
    $('#preview-frame').src = '/?onizleme=' + Date.now();
  }
  $('#preview-reload').addEventListener('click', reloadPreview);

  /* ---------------------------------------------------------------- */
  /* Ayarlar                                                           */
  /* ---------------------------------------------------------------- */

  function renderSettings() {
    const f = $('#settings-form');
    for (const k of ['restaurant_name', 'tagline', 'phone', 'address', 'hours', 'footer_note']) f[k].value = state.settings[k] || '';
    f.show_sold_out.checked = state.settings.show_sold_out === '1';
  }

  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const body = {};
    for (const k of ['restaurant_name', 'tagline', 'phone', 'address', 'hours', 'footer_note']) body[k] = f[k].value;
    body.show_sold_out = f.show_sold_out.checked;
    const r = await run(() => api('PUT', '/settings', body), 'Ayarlar kaydedildi');
    if (r) {
      Object.assign(state.settings, body, { show_sold_out: body.show_sold_out ? '1' : '0' });
      $('#brand-name').textContent = state.settings.restaurant_name;
    }
  });

  $('#password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    if (f.new_password.value !== f.new_password2.value) { toast('Yeni şifreler eşleşmiyor.', 'error'); return; }
    const r = await run(() => api('POST', '/password', {
      current_password: f.current_password.value, new_password: f.new_password.value,
    }), 'Şifre değiştirildi');
    if (r) f.reset();
  });

  // QR kod (yerel kütüphane ile, dış servise bağlanmadan)
  const menuUrl = () => location.origin + '/';
  function buildQr() {
    const qr = window.qrcode(0, 'M');
    qr.addData(menuUrl());
    qr.make();
    return qr;
  }
  function renderQr() {
    $('#qr-url').textContent = menuUrl();
    if (!window.qrcode) return;
    const qr = buildQr();
    const n = qr.getModuleCount();
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `-2 -2 ${n + 4} ${n + 4}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    const bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('x', '-2'); bg.setAttribute('y', '-2'); bg.setAttribute('width', String(n + 4)); bg.setAttribute('height', String(n + 4)); bg.setAttribute('fill', '#fff');
    svg.append(bg);
    const path = document.createElementNS(NS, 'path');
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    path.setAttribute('d', d);
    path.setAttribute('fill', '#000');
    svg.append(path);
    $('#qr-box').replaceChildren(svg);
  }
  function download(href, name) {
    const a = el('a', { href, download: name });
    document.body.append(a); a.click(); a.remove();
  }
  $('#qr-svg').addEventListener('click', () => {
    const svg = $('#qr-box svg');
    if (!svg) return;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', '1024'); clone.setAttribute('height', '1024');
    const url = URL.createObjectURL(new Blob([clone.outerHTML], { type: 'image/svg+xml' }));
    download(url, 'menu-qr.svg');
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  $('#qr-png').addEventListener('click', () => {
    if (!window.qrcode) return;
    const qr = buildQr();
    const n = qr.getModuleCount();
    const scale = Math.floor(1200 / (n + 8));
    const size = (n + 8) * scale;
    const canvas = el('canvas', { width: size, height: size });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + 4) * scale, (r + 4) * scale, scale, scale);
    download(canvas.toDataURL('image/png'), 'menu-qr.png');
  });

  /* ---------------------------------------------------------------- */
  /* Başlangıç                                                         */
  /* ---------------------------------------------------------------- */

  (async function init() {
    try {
      const s = await api('GET', '/status');
      if (s.authenticated) await showApp();
      else if (s.setup_required) {
        showAuth('setup', s.setup_enabled ? '' : 'Kurulum anahtarı (SETUP_KEY) henüz tanımlanmamış. README’deki adımları izleyin.');
      } else showAuth('login');
    } catch (e) {
      showAuth('login', e.message);
    }
  })();
})();
