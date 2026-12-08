/* Public MFC menu and customer order form. Prices are recalculated by the SQL RPC. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const cfg = window.GAZJAVA_CONFIG || {};
  const url = String(cfg.SUPABASE_URL || '').trim();
  const key = String(cfg.SUPABASE_PUBLISHABLE_KEY || '').trim();
  const menuRoot = $('mfcMenu');
  const cartRoot = $('mfcCart');
  const form = $('mfcOrderForm');
  const message = $('mfcOrderMessage');
  const cart = new Map();
  let db = null;

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }
  function rub(value) {
    return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(Number(value) || 0)} ₽`;
  }
  function validImage(value) {
    try {
      const u = new URL(String(value || ''), location.href);
      return ['https:','http:'].includes(u.protocol) ? u.href : '';
    } catch { return ''; }
  }
  function setMessage(text, kind = 'error') {
    message.textContent = text;
    message.className = `form-message ${kind}`;
  }
  function clearMessage() {
    message.textContent = '';
    message.className = 'form-message';
  }
  function renderCart() {
    const rows = [...cart.values()];
    const total = rows.reduce((sum, item) => sum + item.price * item.quantity, 0);
    if (!rows.length) {
      cartRoot.className = 'cart-empty';
      cartRoot.textContent = 'Пока ничего не добавлено. Выберите блюда в меню.';
      $('mfcCartTotal').hidden = true;
      $('mfcSubmitBtn').disabled = true;
      return;
    }
    $('mfcSubmitBtn').disabled = false;
    cartRoot.className = '';
    cartRoot.innerHTML = rows.map(item => `
      <div class="cart-row" data-cart-id="${esc(item.id)}">
        <div><strong>${esc(item.name)}</strong><small>${rub(item.price)} за шт. · ${rub(item.price * item.quantity)}</small></div>
        <div class="qty-controls" aria-label="Количество ${esc(item.name)}">
          <button type="button" data-cart-action="dec" aria-label="Уменьшить количество">−</button>
          <span>${item.quantity}</span>
          <button type="button" data-cart-action="inc" aria-label="Увеличить количество">+</button>
        </div>
      </div>`).join('');
    $('mfcCartTotal').hidden = false;
    $('mfcTotalValue').textContent = rub(total);
  }
  function addToCart(item) {
    const current = cart.get(item.id);
    if (current) current.quantity = Math.min(30, current.quantity + 1);
    else cart.set(item.id, { id: item.id, name: item.name, price: Number(item.price), quantity: 1 });
    renderCart();
    clearMessage();
  }
  function renderMenu(categories, items) {
    if (!categories.length || !items.length) {
      menuRoot.className = 'empty-menu';
      menuRoot.innerHTML = '<strong>Меню скоро появится</strong>Администратор ресторана добавит категории и блюда через CRM.';
      return;
    }
    menuRoot.className = '';
    menuRoot.innerHTML = categories.map(category => {
      const rows = items.filter(item => item.category_id === category.id);
      if (!rows.length) return '';
      return `<section class="menu-category" aria-label="${esc(category.name)}">
        <h3 class="category-title">${esc(category.name)}</h3>
        <div class="menu-grid">${rows.map(item => {
          const photo = validImage(item.image_url);
          return `<article class="menu-card">
            <div class="menu-card-image">${photo ? `<img src="${esc(photo)}" alt="${esc(item.name)}" loading="lazy">` : '🍔'}</div>
            <div class="menu-card-body"><h3>${esc(item.name)}</h3><p>${esc(item.description || 'Позиция меню MFC')}</p>
              <div class="menu-card-foot"><span class="price">${rub(item.price)}</span><button class="add-btn" type="button" data-add-id="${esc(item.id)}">＋ В корзину</button></div>
            </div>
          </article>`;
        }).join('')}</div>
      </section>`;
    }).join('');
    menuRoot.querySelectorAll('[data-add-id]').forEach(button => {
      button.addEventListener('click', () => {
        const item = items.find(row => row.id === button.dataset.addId);
        if (item) addToCart(item);
        button.textContent = 'Добавлено ✓';
        window.setTimeout(() => { button.textContent = '＋ В корзину'; }, 1000);
      });
    });
  }
  async function loadMenu() {
    try {
      const [categoryResult, itemResult] = await Promise.all([
        db.from('mfc_menu_categories').select('id,name,description,display_order').eq('is_active', true).order('display_order').order('name'),
        db.from('mfc_menu_items').select('id,category_id,name,description,price,image_url,display_order').eq('is_active', true).eq('is_available', true).order('display_order').order('name')
      ]);
      if (categoryResult.error) throw categoryResult.error;
      if (itemResult.error) throw itemResult.error;
      renderMenu(categoryResult.data || [], itemResult.data || []);
    } catch (error) {
      menuRoot.className = 'empty-menu';
      menuRoot.innerHTML = `<strong>Не удалось загрузить меню</strong>${esc(error.message || 'Проверьте настройки Supabase и выполненную миграцию MFC.')}`;
    }
  }

  cartRoot.addEventListener('click', event => {
    const button = event.target.closest('[data-cart-action]');
    if (!button) return;
    const row = button.closest('[data-cart-id]');
    const item = cart.get(row?.dataset.cartId);
    if (!item) return;
    if (button.dataset.cartAction === 'inc') item.quantity = Math.min(30, item.quantity + 1);
    else item.quantity -= 1;
    if (item.quantity <= 0) cart.delete(item.id);
    renderCart();
  });

  $('mfcOrderType').addEventListener('change', () => {
    const delivery = $('mfcOrderType').value === 'delivery';
    $('mfcAddressWrap').hidden = !delivery;
    $('mfcAddress').required = delivery;
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearMessage();
    if (!cart.size) return setMessage('Сначала добавьте хотя бы одно блюдо в корзину.');
    if (!$('mfcConsent').checked) return setMessage('Нужно согласие на обработку контактных данных.');
    const button = $('mfcSubmitBtn');
    const oldText = button.textContent;
    button.disabled = true;
    button.textContent = 'Отправляем заказ…';
    try {
      const { data, error } = await db.rpc('mfc_submit_order', {
        p_customer_name: $('mfcCustomerName').value.trim(),
        p_phone: $('mfcPhone').value.trim(),
        p_order_type: $('mfcOrderType').value,
        p_address: $('mfcAddress').value.trim(),
        p_comment: $('mfcComment').value.trim(),
        p_items: [...cart.values()].map(item => ({ id: item.id, quantity: item.quantity })),
        p_consent: true
      });
      if (error) throw error;
      const orderNumber = data?.order_number ? `№ ${data.order_number}` : 'создан';
      const sum = data?.total_amount !== undefined ? ` Сумма: ${rub(data.total_amount)}.` : '';
      setMessage(`Заказ ${orderNumber} отправлен в ресторан.${sum} Сотрудник свяжется с вами для подтверждения.`, 'success');
      cart.clear();
      renderCart();
      form.reset();
      $('mfcAddressWrap').hidden = true;
      $('mfcAddress').required = false;
    } catch (error) {
      setMessage(error.message || 'Не удалось отправить заказ. Проверьте данные и повторите попытку.');
    } finally {
      button.disabled = !cart.size;
      button.textContent = oldText;
    }
  });

  if (!window.supabase?.createClient || !url || !key || url.includes('YOUR_PROJECT_REF') || key.includes('REPLACE_ME')) {
    menuRoot.className = 'empty-menu';
    menuRoot.innerHTML = '<strong>Меню пока не подключено</strong>Администратору нужно заполнить параметры Supabase в assets/config.js и выполнить миграцию MFC.';
    $('mfcSubmitBtn').disabled = true;
    renderCart();
    return;
  }
  db = window.supabase.createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  renderCart();
  loadMenu();
})();
