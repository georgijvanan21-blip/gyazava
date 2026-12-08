/* Dynamic public sections for ООО «Газява». Static HTML remains as fallback until Supabase content loads. */
(() => {
  'use strict';
  const api = window.GazJavaCRM;
  if (!api?.getSiteContent) return;

  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
  const money = value => `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Math.max(0, Number(value) || 0))} ₽`;
  const text = (id, value) => { const el = $(id); if (el) el.textContent = String(value ?? ''); };

  function renderPitbike(data) {
    if (!data) return;
    text('pitbikeKicker', data.kicker);
    text('pitbikeTitleMain', data.title);
    text('pitbikeTitleAccent', data.accent);
    text('pitbikeIntro', data.intro);
    text('pitbikeStampNumber', data.stamp_number || '01');
    const stamp = $('pitbikeStampLabel');
    if (stamp) stamp.innerHTML = esc(data.stamp_label || 'МОТО\nСЕЗОН').replace(/\r?\n/g, '<br>');
    text('pitbikeFootnote', data.footnote);
    text('pitbikeButtonText', data.button_text || 'Узнать о программе');
    const grid = $('pitbikeInfoGrid');
    if (!grid || !Array.isArray(data.cards)) return;
    grid.innerHTML = data.cards.slice(0, 6).map(card => `
      <article class="pitbike-info-card">
        <span>${esc(card.icon || '🏁')}</span>
        <h3>${esc(card.title)}</h3>
        <p>${esc(card.text)}</p>
      </article>`).join('');
  }

  function renderDogs(data) {
    if (!data) return;
    text('dogsKicker', data.kicker);
    text('dogsTitleMain', data.title);
    text('dogsTitleAccent', data.accent);
    text('dogsIntro', data.intro);
    text('dogsBadgeTitle', data.badge_title || 'Хвостатая галерея');
    text('dogsFootnote', data.footnote);
    const items = (Array.isArray(data.items) ? data.items : [])
      .filter(item => item && item.active !== false)
      .sort((a, b) => (Number(a.display_order) || 0) - (Number(b.display_order) || 0));
    text('dogsBadgeCount', `${items.length} ${data.badge_subtitle || 'фотографий'}`);
    const gallery = $('dogGallery');
    if (!gallery) return;
    if (!items.length) {
      gallery.innerHTML = '<p class="dog-corner-footnote">Галерея скоро пополнится.</p>';
      return;
    }
    gallery.innerHTML = items.map((item, index) => {
      const image = api.siteContentImageUrl(item.image) || 'assets/logo-gazjava.png';
      const caption = item.caption || `№ ${String(index + 1).padStart(2, '0')}`;
      return `<figure class="dog-card">
        <img src="${esc(image)}" alt="${esc(item.alt || item.title || 'Собака')}" loading="lazy" decoding="async">
        <figcaption><strong>${esc(item.title || 'Хвостатый герой')}</strong><small>${esc(caption)}</small></figcaption>
      </figure>`;
    }).join('');
  }

  function packagePrice(pack) {
    const base = Math.max(0, Number(pack.price) || 0);
    const type = pack.discount_type || 'none';
    const raw = Math.max(0, Number(pack.discount_value) || 0);
    let discount = 0;
    if (type === 'percent') discount = Math.min(base, Math.round(base * Math.min(raw, 100) / 100));
    else if (type === 'fixed') discount = Math.min(base, raw);
    return { base, discount, final: Math.max(0, base - discount), type, raw };
  }

  function renderPackages(data) {
    if (!data) return;
    text('packagesKicker', data.kicker);
    text('packagesTitle', data.title);
    text('packagesIntro', data.intro);
    const grid = $('packageGrid');
    if (!grid) return;
    const packs = (Array.isArray(data.items) ? data.items : [])
      .filter(pack => pack && pack.active !== false)
      .sort((a, b) => (Number(a.display_order) || 0) - (Number(b.display_order) || 0));
    const cards = packs.map(pack => {
      const price = packagePrice(pack);
      const discountLabel = price.type === 'percent'
        ? `−${Math.min(price.raw, 100)}%`
        : price.type === 'fixed' ? `−${money(price.discount)}` : '';
      const priceMarkup = price.discount > 0
        ? `<div class="package-price"><span class="package-price-old">${money(price.base)}</span><strong class="package-price-current">${money(price.final)}</strong><span class="package-discount-badge">Скидка ${esc(discountLabel)}</span><small>цена с учётом скидки</small></div>`
        : `<div class="package-price"><strong class="package-price-current">${money(price.base)}</strong><small>стоимость пакета</small></div>`;
      const items = (Array.isArray(pack.items) ? pack.items : []).filter(Boolean).map(item => `<li>${esc(item)}</li>`).join('');
      return `<article class="package-card${pack.featured ? ' featured' : ''}" data-package-id="${esc(pack.id)}">
        <span class="package-tag">${esc(pack.tag || 'Пакет отдыха')}</span>
        <h3>${esc(pack.title || 'Пакет отдыха')}</h3>
        <div class="package-desc">${esc(pack.description || '')}</div>
        ${priceMarkup}
        <ul class="package-list">${items}</ul>
        <button class="btn ${pack.featured ? 'btn-primary' : 'btn-secondary'} choose-package" type="button" data-package="${esc(pack.title || '')}" data-price="${esc(money(price.final))}">Выбрать пакет</button>
      </article>`;
    }).join('');
    grid.innerHTML = `${cards || '<p class="package-legal">Пакеты временно недоступны. Уточните варианты через форму заявки.</p>'}<p class="package-legal">${esc(data.legal || '')}</p>`;
  }

  let refreshQueued = false;
  async function refreshAll() {
    if (refreshQueued || document.visibilityState === 'prerender') return;
    refreshQueued = true;
    try {
      const [pitbike, dogs, packages] = await Promise.all([
        api.getSiteContent('pitbike'), api.getSiteContent('dogs'), api.getSiteContent('packages')
      ]);
      if (pitbike?.content) renderPitbike(pitbike.content);
      if (dogs?.content) renderDogs(dogs.content);
      if (packages?.content) renderPackages(packages.content);
    } catch (error) {
      // Keep the baked-in HTML as a graceful fallback if the content migration is not applied yet.
      console.info('Динамический контент сайта пока недоступен; отображается встроенный вариант.', error.message);
    } finally {
      refreshQueued = false;
    }
  }

  refreshAll();
  const controller = new AbortController();
  api.subscribeSiteContent?.(() => refreshAll(), controller.signal).catch(error => {
    console.info('Supabase Realtime контента недоступен; работает периодическое обновление.', error.message);
  });
  const timer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshAll();
  }, 60000);
  window.addEventListener('pagehide', () => { controller.abort(); clearInterval(timer); }, { once: true });
})();
