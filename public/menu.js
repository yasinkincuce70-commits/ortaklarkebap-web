(() => {
  'use strict';

  const POLL_MS = 30000; // Sayfa açıkken 30 saniyede bir güncel fiyat kontrolü
  const menuEl = document.getElementById('menu');
  const navEl = document.getElementById('cat-nav-inner');
  const footerEl = document.getElementById('footer');

  let currentVersion = null;
  let observer = null;
  let manualScrollUntil = 0;

  const fmtWhole = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 0 });
  const fmtFrac = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', minimumFractionDigits: 2 });
  const formatPrice = (kurus) => (kurus % 100 === 0 ? fmtWhole : fmtFrac).format(kurus / 100);

  // Güvenli DOM oluşturucu: metinler her zaman textContent ile eklenir (XSS önlemi).
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function render(data) {
    currentVersion = data.version;
    const s = data.settings || {};
    document.getElementById('restaurant-name').textContent = s.restaurant_name || 'Ortaklar Kebap';
    document.getElementById('tagline').textContent = s.tagline || '';
    document.title = (s.restaurant_name || 'Menü') + ' – Menü';

    const activeId = navEl.querySelector('[aria-current="true"]')?.dataset.target;

    // Kategoriler
    navEl.replaceChildren();
    const sections = [];
    for (const cat of data.categories) {
      const sectionId = 'kategori-' + cat.id;
      const chip = el('button', { class: 'cat-chip', type: 'button', 'data-target': sectionId, text: cat.name });
      chip.addEventListener('click', () => goTo(sectionId));
      navEl.append(chip);

      const list = el('ul', { class: 'items' });
      for (const p of cat.products) {
        const portions = Array.isArray(p.portions) ? p.portions : [];
        const name = el('span', { class: 'item-name' }, p.name, p.sold_out ? el('span', { class: 'sold-badge', text: 'Tükendi' }) : null);
        let body;
        if (portions.length) {
          // Porsiyonlu ürün: ad üstte, her porsiyon kendi fiyatıyla altında
          body = [
            el('div', { class: 'item-row' }, name),
            p.description ? el('p', { class: 'item-desc', text: p.description }) : null,
            el('ul', { class: 'portions' }, ...portions.map((o) =>
              el('li', { class: 'portion-row' },
                el('span', { class: 'portion-name', text: o.name }),
                el('span', { class: 'item-leader', 'aria-hidden': 'true' }),
                el('span', { class: 'portion-price', text: formatPrice(o.price) })
              )
            )),
          ];
        } else {
          // Porsiyon tanımlı değil: varsayılan tek fiyat
          body = [
            el('div', { class: 'item-row' },
              name,
              el('span', { class: 'item-leader', 'aria-hidden': 'true' }),
              el('span', { class: 'item-price', text: formatPrice(p.price) })
            ),
            p.description ? el('p', { class: 'item-desc', text: p.description }) : null,
          ];
        }
        if (p.image) {
          // Görsel: küçük hali listede, tıklayınca büyük hali açılır
          const thumb = el('button', { class: 'item-thumb', type: 'button', 'aria-label': p.name + ' görselini büyüt' },
            el('img', { src: '/img/' + p.image + '/thumb.jpg', alt: p.name, width: '400', height: '280', loading: 'lazy', decoding: 'async' })
          );
          thumb.addEventListener('click', () => openLightbox(p));
          list.append(el('li', { class: 'item has-img' + (p.sold_out ? ' is-sold-out' : '') },
            thumb, el('div', { class: 'item-body' }, ...body)));
        } else {
          list.append(el('li', { class: 'item' + (p.sold_out ? ' is-sold-out' : '') }, ...body));
        }
      }
      sections.push(
        el('section', { class: 'cat-section', id: sectionId, 'aria-labelledby': sectionId + '-t' },
          el('h2', { class: 'cat-title', id: sectionId + '-t', text: cat.name }),
          list
        )
      );
    }
    if (sections.length) menuEl.replaceChildren(...sections);
    else menuEl.replaceChildren(el('p', { class: 'menu-empty', text: 'Menü şu anda güncelleniyor.' }));

    document.getElementById('cat-nav').hidden = sections.length === 0;

    // Alt bilgi
    const f = [];
    if (s.address) f.push(el('p', { text: s.address }));
    if (s.phone) {
      const tel = s.phone.replace(/[^\d+]/g, '');
      f.push(el('p', null, el('a', { href: 'tel:' + tel, text: s.phone })));
    }
    if (s.hours) f.push(el('p', { text: s.hours }));
    if (s.footer_note) f.push(el('p', { class: 'footer-note', text: s.footer_note }));
    footerEl.replaceChildren(...f);

    setupScrollSpy();
    setActive(activeId && document.getElementById(activeId) ? activeId : sections[0]?.id);
  }

  // Büyütülmüş görsel penceresi
  const lightbox = document.getElementById('lightbox');
  const lbImg = document.getElementById('lightbox-img');
  const lbCap = document.getElementById('lightbox-caption');
  function openLightbox(p) {
    if (!lightbox || typeof lightbox.showModal !== 'function') { window.open('/img/' + p.image + '/display.jpg', '_blank'); return; }
    lbImg.src = '/img/' + p.image + '/thumb.jpg'; // anında göster, büyüğü gelince değiştir
    lbImg.alt = p.name;
    const big = new Image();
    big.onload = () => { if (lbImg.alt === p.name) lbImg.src = big.src; };
    big.src = '/img/' + p.image + '/display.jpg';
    lbCap.textContent = p.name;
    lightbox.showModal();
  }
  if (lightbox) {
    lightbox.addEventListener('click', () => lightbox.close()); // her yere dokununca kapanır
    lightbox.addEventListener('close', () => { lbImg.removeAttribute('src'); lbImg.alt = ''; });
  }

  function goTo(sectionId) {
    const target = document.getElementById(sectionId);
    if (!target) return;
    manualScrollUntil = Date.now() + 900;
    setActive(sectionId);
    target.scrollIntoView({ block: 'start' });
  }

  function setActive(sectionId) {
    if (!sectionId) return;
    for (const chip of navEl.children) {
      const on = chip.dataset.target === sectionId;
      chip.setAttribute('aria-current', on ? 'true' : 'false');
      if (on) {
        const left = chip.offsetLeft - (navEl.clientWidth - chip.offsetWidth) / 2;
        navEl.scrollTo({ left: Math.max(0, left) });
      }
    }
  }

  function setupScrollSpy() {
    if (observer) observer.disconnect();
    if (!('IntersectionObserver' in window)) return;
    observer = new IntersectionObserver(
      (entries) => {
        if (Date.now() < manualScrollUntil) return;
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: '-70px 0px -65% 0px', threshold: 0 }
    );
    menuEl.querySelectorAll('.cat-section').forEach((s) => observer.observe(s));
  }

  async function refresh() {
    try {
      const res = await fetch('/api/menu', { cache: 'no-cache', headers: { Accept: 'application/json' } });
      if (!res.ok) return;
      const data = await res.json();
      if (data.version !== currentVersion) render(data);
    } catch {
      /* Bağlantı yoksa mevcut menü gösterilmeye devam eder */
    }
  }

  // İlk açılış: sunucunun sayfaya gömdüğü veri (ek istek yok)
  const embedded = document.getElementById('menu-data');
  if (embedded) {
    try { render(JSON.parse(embedded.textContent)); } catch { refresh(); }
  } else {
    refresh();
  }

  // Sayfa yenilenmeden güncel fiyatlar
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  window.addEventListener('focus', refresh);
})();
