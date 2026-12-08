/* Admin-only content editor for pitbike, dogs gallery and holiday packages. */
(() => {
  'use strict';
  const api = window.GazJavaCRM;
  const panel = document.getElementById('siteContentPanel');
  const dashboard = document.getElementById('dashboardView');
  if (!api || !panel || !dashboard) return;

  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const money = value => `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Math.max(0, Number(value) || 0))} ₽`;
  const input = id => $(id)?.value ?? '';
  const set = (id, value) => { if ($(id)) $(id).value = String(value ?? ''); };
  const check = (id, value) => { if ($(id)) $(id).checked = value !== false; };
  let content = { pitbike: null, dogs: null, packages: null };
  let dogPreviewUrl = null;
  let initialized = false;
  let realtimeController = null;
  let poll = null;

  function showMessage(id, message, isError = false) {
    const el = $(id);
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('error', isError);
    el.style.display = 'block';
  }
  function clearMessage(id) {
    const el = $(id);
    if (el) { el.textContent = ''; el.style.display = 'none'; el.classList.remove('error'); }
  }
  function currentPane() { return document.querySelector('[data-site-pane]:not([hidden])'); }
  function hasFocusedEditor() {
    const active = document.activeElement;
    return panel.contains(active) && active && !['BUTTON', 'BODY'].includes(active.tagName);
  }
  function setTab(key) {
    document.querySelectorAll('[data-site-tab]').forEach(button => {
      const active = button.dataset.siteTab === key;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-site-pane]').forEach(pane => { pane.hidden = pane.dataset.sitePane !== key; });
  }

  async function loadContent(silent = false) {
    try {
      const rows = await api.getAllSiteContent();
      content = {
        pitbike: rows.pitbike?.content || null,
        dogs: rows.dogs?.content || null,
        packages: rows.packages?.content || null
      };
      if (!content.pitbike || !content.dogs || !content.packages) {
        throw new Error('В таблице site_content отсутствуют записи. Выполните site_content_migration.sql в Supabase SQL Editor.');
      }
      fillPitbikeForm(); fillDogsMetaForm(); fillPackagesMetaForm(); renderDogs(); renderPackages(); updatePackagePreview();
      if (!silent) showMessage('pitbikeEditorMessage', 'Данные загружены из Supabase.');
    } catch (error) {
      if (!silent) {
        showMessage('pitbikeEditorMessage', `Не удалось загрузить содержимое: ${error.message}`, true);
        showMessage('dogEditMessage', 'Проверьте, что миграция site_content_migration.sql выполнена в Supabase.', true);
        showMessage('packageEditMessage', 'Проверьте, что миграция site_content_migration.sql выполнена в Supabase.', true);
      }
      console.warn('GazJava site content editor:', error);
    }
  }

  function fillPitbikeForm() {
    const d = content.pitbike || {};
    set('pitbikeEditKicker', d.kicker); set('pitbikeEditTitle', d.title); set('pitbikeEditAccent', d.accent);
    set('pitbikeEditIntro', d.intro); set('pitbikeEditStampNumber', d.stamp_number); set('pitbikeEditStampLabel', d.stamp_label);
    set('pitbikeEditFootnote', d.footnote); set('pitbikeEditButton', d.button_text);
    (Array.isArray(d.cards) ? d.cards : []).slice(0, 3).forEach((card, index) => {
      const n = index + 1;
      set(`pitbikeCard${n}Icon`, card.icon); set(`pitbikeCard${n}Title`, card.title); set(`pitbikeCard${n}Text`, card.text);
    });
  }
  function fillDogsMetaForm() {
    const d = content.dogs || {};
    set('dogsEditKicker', d.kicker); set('dogsEditTitle', d.title); set('dogsEditAccent', d.accent);
    set('dogsEditIntro', d.intro); set('dogsEditBadge', d.badge_title); set('dogsEditBadgeSuffix', d.badge_subtitle); set('dogsEditFootnote', d.footnote);
  }
  function fillPackagesMetaForm() {
    const d = content.packages || {};
    set('packagesEditKicker', d.kicker); set('packagesEditTitle', d.title); set('packagesEditIntro', d.intro); set('packagesEditLegal', d.legal);
  }

  function dogImageUrl(item) { return api.siteContentImageUrl(item?.image) || 'assets/logo-gazjava.png'; }
  function renderDogs() {
    const list = $('dogEditorList');
    if (!list) return;
    const items = (content.dogs?.items || []).slice().sort((a,b) => (Number(a.display_order)||0)-(Number(b.display_order)||0));
    if (!items.length) { list.innerHTML = '<div class="panel empty">Фотографий пока нет. Добавьте первую запись.</div>'; return; }
    list.innerHTML = items.map(item => `<article class="site-editor-row" data-dog-id="${esc(item.id)}">
      <img src="${esc(dogImageUrl(item))}" alt="${esc(item.alt || item.title)}">
      <div><strong>${esc(item.title || 'Без подписи')}</strong><small>${esc(item.caption || '')} · Порядок: ${Number(item.display_order)||0} · ${item.active === false ? 'Скрыта' : 'Опубликована'}</small><small>${esc(item.image || 'Без фотографии')}</small></div>
      <div class="site-editor-row-actions"><button class="btn btn-light btn-small" type="button" data-dog-action="edit">Изменить</button><button class="btn btn-light btn-small" type="button" data-dog-action="toggle">${item.active === false ? 'Показать' : 'Скрыть'}</button><button class="btn btn-danger btn-small" type="button" data-dog-action="delete">Удалить</button></div>
    </article>`).join('');
  }
  function resetDogForm() {
    $('dogEditorForm').reset(); set('dogEditId',''); set('dogEditOrder', String((content.dogs?.items || []).reduce((m,x)=>Math.max(m,Number(x.display_order)||0),0)+1));
    check('dogEditActive', true); $('dogEditPreview').src = 'assets/logo-gazjava.png'; $('dogFormHeading').textContent = 'Добавить фотографию собаки'; $('saveDogBtn').textContent = 'Добавить фото'; $('cancelDogEditBtn').classList.add('hidden'); clearMessage('dogEditMessage');
    if (dogPreviewUrl) { URL.revokeObjectURL(dogPreviewUrl); dogPreviewUrl = null; }
  }
  function editDog(item) {
    set('dogEditId', item.id); set('dogEditTitle', item.title); set('dogEditCaption', item.caption); set('dogEditAlt', item.alt);
    set('dogEditOrder', item.display_order); check('dogEditActive', item.active !== false);
    set('dogEditPhoto',''); $('dogEditPreview').src = dogImageUrl(item); $('dogFormHeading').textContent = `Редактировать: ${item.title || 'фотография'}`;
    $('saveDogBtn').textContent = 'Сохранить фото'; $('cancelDogEditBtn').classList.remove('hidden'); clearMessage('dogEditMessage');
    $('dogEditorForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function packageCalculation(item) {
    const base = Math.max(0, Number(item.price) || 0);
    const type = item.discount_type || 'none';
    const value = Math.max(0, Number(item.discount_value) || 0);
    const discount = type === 'percent' ? Math.min(base, Math.round(base * Math.min(value,100) / 100)) : type === 'fixed' ? Math.min(base,value) : 0;
    return { base, discount, final: Math.max(0, base - discount), type, value };
  }
  function renderPackages() {
    const list = $('packageEditorList');
    if (!list) return;
    const items = (content.packages?.items || []).slice().sort((a,b)=>(Number(a.display_order)||0)-(Number(b.display_order)||0));
    if (!items.length) { list.innerHTML = '<div class="panel empty">Пакетов пока нет. Добавьте первый пакет.</div>'; return; }
    list.innerHTML = items.map(item => {
      const p = packageCalculation(item);
      const discount = p.discount > 0 ? ` · скидка ${p.type === 'percent' ? `${p.value}%` : money(p.discount)}` : '';
      return `<article class="site-editor-row" data-package-id="${esc(item.id)}"><div class="site-editor-row-icon" aria-hidden="true">${item.featured ? '⭐' : '🎟️'}</div><div><strong>${esc(item.title)}</strong><small>Базовая цена: ${money(p.base)} · Итог: ${money(p.final)}${discount}</small><small>${esc(item.active === false ? 'Скрыт' : 'Опубликован')} · Порядок: ${Number(item.display_order)||0} · ${esc(item.tag||'')}</small></div><div class="site-editor-row-actions"><button class="btn btn-light btn-small" type="button" data-package-action="edit">Изменить</button><button class="btn btn-light btn-small" type="button" data-package-action="toggle">${item.active === false ? 'Показать' : 'Скрыть'}</button><button class="btn btn-danger btn-small" type="button" data-package-action="delete">Удалить</button></div></article>`;
    }).join('');
  }
  function updatePackagePreview() {
    const price = Math.max(0, Number(input('packageEditPrice')) || 0);
    const type = input('packageDiscountType');
    const raw = Math.max(0, Number(input('packageDiscountValue')) || 0);
    const discount = type === 'percent' ? Math.min(price, Math.round(price * Math.min(raw,100)/100)) : type === 'fixed' ? Math.min(price,raw) : 0;
    $('packagePricePreview').textContent = `Итоговая цена: ${money(price-discount)} (экономия ${money(discount)})`;
    $('packageDiscountValue').disabled = type === 'none';
    $('packageDiscountValue').max = type === 'percent' ? '100' : String(price);
  }
  function resetPackageForm() {
    $('packageEditorForm').reset(); set('packageEditId',''); set('packageEditOrder',String((content.packages?.items || []).reduce((m,x)=>Math.max(m,Number(x.display_order)||0),0)+1));
    set('packageEditPrice','0'); set('packageDiscountValue','0'); set('packageDiscountType','none'); check('packageEditActive',true); check('packageEditFeatured',false);
    $('packageFormHeading').textContent='Добавить пакет'; $('savePackageBtn').textContent='Добавить пакет'; $('cancelPackageEditBtn').classList.add('hidden'); clearMessage('packageEditMessage'); updatePackagePreview();
  }
  function editPackage(item) {
    set('packageEditId',item.id);set('packageEditTag',item.tag);set('packageEditTitle',item.title);set('packageEditOrder',item.display_order);
    set('packageEditDescription',item.description);set('packageEditPrice',item.price);set('packageDiscountType',item.discount_type||'none');set('packageDiscountValue',item.discount_value||0);
    set('packageEditItems',(item.items||[]).join('\n'));check('packageEditFeatured',!!item.featured);check('packageEditActive',item.active!==false);
    $('packageFormHeading').textContent=`Редактировать: ${item.title}`;$('savePackageBtn').textContent='Сохранить пакет';$('cancelPackageEditBtn').classList.remove('hidden');clearMessage('packageEditMessage');updatePackagePreview();
    $('packageEditorForm').scrollIntoView({behavior:'smooth',block:'center'});
  }

  async function saveContent(key, value, messageId, successText) {
    try {
      await api.saveSiteContent(key, value);
      content[key] = value;
      showMessage(messageId, successText || 'Сохранено. Главная страница обновится автоматически.');
      renderDogs(); renderPackages();
      return true;
    } catch (error) {
      showMessage(messageId, `Не удалось сохранить: ${error.message}`, true);
      return false;
    }
  }

  function init() {
    if (initialized || panel.classList.contains('hidden')) return;
    initialized = true;
    panel.querySelectorAll('[data-site-tab]').forEach(button => button.addEventListener('click', () => setTab(button.dataset.siteTab)));
    $('refreshSiteContentBtn').addEventListener('click', () => loadContent(false));

    $('pitbikeEditorForm').addEventListener('submit', async event => {
      event.preventDefault();
      const old = content.pitbike || {};
      const cards = [1,2,3].map(n => ({ icon:input(`pitbikeCard${n}Icon`).trim(), title:input(`pitbikeCard${n}Title`).trim(), text:input(`pitbikeCard${n}Text`).trim() }));
      if (cards.some(card => !card.title || !card.text)) return showMessage('pitbikeEditorMessage','Заполните заголовок и текст каждой карточки.',true);
      const value = { ...old, kicker:input('pitbikeEditKicker').trim(), title:input('pitbikeEditTitle').trim(), accent:input('pitbikeEditAccent').trim(), intro:input('pitbikeEditIntro').trim(), stamp_number:input('pitbikeEditStampNumber').trim(), stamp_label:input('pitbikeEditStampLabel').trim(), cards, footnote:input('pitbikeEditFootnote').trim(), button_text:input('pitbikeEditButton').trim() };
      if (!value.kicker || !value.title || !value.accent || !value.intro) return showMessage('pitbikeEditorMessage','Заполните надзаголовок, заголовок и описание.',true);
      await saveContent('pitbike',value,'pitbikeEditorMessage','Питбайк-блок сохранён. Главная страница обновится автоматически.');
    });

    $('dogsMetaForm').addEventListener('submit', async event => {
      event.preventDefault();
      const old = content.dogs || {};
      const value = { ...old, kicker:input('dogsEditKicker').trim(), title:input('dogsEditTitle').trim(), accent:input('dogsEditAccent').trim(), intro:input('dogsEditIntro').trim(), badge_title:input('dogsEditBadge').trim(), badge_subtitle:input('dogsEditBadgeSuffix').trim(), footnote:input('dogsEditFootnote').trim() };
      await saveContent('dogs',value,'dogsMetaMessage','Заголовки галереи сохранены.');
    });
    $('dogEditPhoto').addEventListener('change', () => {
      const file=$('dogEditPhoto').files?.[0];
      if (dogPreviewUrl) URL.revokeObjectURL(dogPreviewUrl);
      dogPreviewUrl = file ? URL.createObjectURL(file) : null;
      if (dogPreviewUrl) $('dogEditPreview').src=dogPreviewUrl;
    });
    $('dogEditorForm').addEventListener('submit', async event => {
      event.preventDefault();
      const id=input('dogEditId').trim();
      const oldItems=(content.dogs?.items||[]).slice();
      const index=oldItems.findIndex(x=>x.id===id);
      const old=index>=0?oldItems[index]:{};
      const file=$('dogEditPhoto').files?.[0];
      const button=$('saveDogBtn');button.disabled=true;const original=button.textContent;button.textContent=file?'Загружаем фото…':'Сохраняем…';
      try {
        let image=old.image||'';
        if(file) image=await api.uploadSiteContentPhoto(file,'dogs');
        if(!image) throw new Error('Добавьте фотографию для карточки.');
        const item={ id:id||`dog-${Date.now()}`, title:input('dogEditTitle').trim(), caption:input('dogEditCaption').trim(), alt:input('dogEditAlt').trim(), display_order:Math.max(0,Math.min(10000,Number(input('dogEditOrder'))||0)), image, active:$('dogEditActive').checked };
        if(item.title.length<2) throw new Error('Подпись должна содержать не менее двух символов.');
        if(index>=0) oldItems[index]=item; else oldItems.push(item);
        const ok=await saveContent('dogs',{...(content.dogs||{}),items:oldItems},'dogEditMessage',index>=0?'Карточка собаки обновлена.':'Фотография добавлена в галерею.');
        if(ok) {
          if(file && old.image && !old.image.startsWith('assets/') && old.image !== image) {
            try { await api.deleteSiteContentPhoto(old.image); } catch (cleanupError) { console.warn('Старая фотография осталась в Storage:', cleanupError.message); }
          }
          resetDogForm();
        } else if (file && image) {
          try { await api.deleteSiteContentPhoto(image); } catch {}
        }
      } catch(error) { showMessage('dogEditMessage',`Не удалось сохранить: ${error.message}`,true); }
      finally {button.disabled=false;button.textContent=$('dogEditId').value?'Сохранить фото':'Добавить фото';}
    });
    $('cancelDogEditBtn').addEventListener('click',resetDogForm);
    $('dogEditorList').addEventListener('click',async event=>{
      const row=event.target.closest('[data-dog-id]');if(!row)return;
      const item=(content.dogs?.items||[]).find(x=>x.id===row.dataset.dogId);if(!item)return;
      const action=event.target.closest('[data-dog-action]')?.dataset.dogAction;if(!action)return;
      if(action==='edit'){editDog(item);return;}
      if(action==='toggle'){
        const items=(content.dogs.items||[]).map(x=>x.id===item.id?{...x,active:x.active===false}:x);
        await saveContent('dogs',{...content.dogs,items},'dogEditMessage',item.active===false?'Фотография опубликована.':'Фотография скрыта.');return;
      }
      if(action==='delete'){
        if(!confirm(`Удалить фотографию «${item.title}» из галереи?`))return;
        const items=(content.dogs.items||[]).filter(x=>x.id!==item.id);
        if(await saveContent('dogs',{...content.dogs,items},'dogEditMessage','Фотография удалена из галереи.')) {
          if(item.image && !item.image.startsWith('assets/')) { try { await api.deleteSiteContentPhoto(item.image); } catch (cleanupError) { console.warn('Файл остался в Storage:', cleanupError.message); } }
          resetDogForm();
        }
      }
    });

    $('packagesMetaForm').addEventListener('submit',async event=>{
      event.preventDefault();
      const old=content.packages||{};
      const value={...old,kicker:input('packagesEditKicker').trim(),title:input('packagesEditTitle').trim(),intro:input('packagesEditIntro').trim(),legal:input('packagesEditLegal').trim()};
      await saveContent('packages',value,'packagesMetaMessage','Заголовок и примечание пакетов сохранены.');
    });
    ['packageEditPrice','packageDiscountValue','packageDiscountType'].forEach(id=>$(id).addEventListener('input',updatePackagePreview));
    $('packageEditorForm').addEventListener('submit',async event=>{
      event.preventDefault();
      const id=input('packageEditId').trim();
      const items=(content.packages?.items||[]).slice();
      const index=items.findIndex(x=>x.id===id);
      const price=Math.max(0,Number(input('packageEditPrice'))||0);
      const discountType=input('packageDiscountType');
      const discountValue=Math.max(0,Number(input('packageDiscountValue'))||0);
      if(!input('packageEditTitle').trim())return showMessage('packageEditMessage','Укажите название пакета.',true);
      if(!Number.isFinite(price)||price>100000000)return showMessage('packageEditMessage','Проверьте базовую цену.',true);
      if(discountType==='percent'&&discountValue>100)return showMessage('packageEditMessage','Процент скидки не может быть больше 100%.',true);
      if(discountType==='fixed'&&discountValue>price)return showMessage('packageEditMessage','Фиксированная скидка не может превышать базовую цену.',true);
      const pack={
        id:id||`package-${Date.now()}`, tag:input('packageEditTag').trim(), title:input('packageEditTitle').trim(),
        description:input('packageEditDescription').trim(), price, discount_type:discountType,
        discount_value:discountType==='none'?0:discountValue,
        items:input('packageEditItems').split(/\r?\n/).map(x=>x.trim()).filter(Boolean).slice(0,30),
        featured:$('packageEditFeatured').checked, active:$('packageEditActive').checked,
        display_order:Math.max(0,Math.min(10000,Number(input('packageEditOrder'))||0))
      };
      if(index>=0)items[index]=pack;else items.push(pack);
      const button=$('savePackageBtn');button.disabled=true;button.textContent='Сохраняем…';
      try {
        const ok=await saveContent('packages',{...(content.packages||{}),items},'packageEditMessage',index>=0?'Пакет обновлён.':'Пакет добавлен.');
        if(ok)resetPackageForm();
      } finally {button.disabled=false;button.textContent=$('packageEditId').value?'Сохранить пакет':'Добавить пакет';}
    });
    $('cancelPackageEditBtn').addEventListener('click',resetPackageForm);
    $('packageEditorList').addEventListener('click',async event=>{
      const row=event.target.closest('[data-package-id]');if(!row)return;
      const item=(content.packages?.items||[]).find(x=>x.id===row.dataset.packageId);if(!item)return;
      const action=event.target.closest('[data-package-action]')?.dataset.packageAction;if(!action)return;
      if(action==='edit'){editPackage(item);return;}
      if(action==='toggle'){
        const items=(content.packages.items||[]).map(x=>x.id===item.id?{...x,active:x.active===false}:x);
        await saveContent('packages',{...content.packages,items},'packageEditMessage',item.active===false?'Пакет опубликован.':'Пакет скрыт.');return;
      }
      if(action==='delete'){
        if(!confirm(`Удалить пакет «${item.title}»?`))return;
        const items=(content.packages.items||[]).filter(x=>x.id!==item.id);
        if(await saveContent('packages',{...content.packages,items},'packageEditMessage','Пакет удалён.'))resetPackageForm();
      }
    });

    loadContent(false);
    realtimeController=new AbortController();
    api.subscribeSiteContent?.(() => {
      if (!hasFocusedEditor()) loadContent(true);
    },realtimeController.signal).catch(error=>console.info('Синхронизация редактора контента недоступна:',error.message));
    poll=setInterval(()=>{if(document.visibilityState==='visible'&&!hasFocusedEditor())loadContent(true);},60000);
  }

  function tryInit() {
    if (dashboard.style.display !== 'none' && !panel.classList.contains('hidden')) init();
  }
  const observer = new MutationObserver(tryInit);
  observer.observe(dashboard,{attributes:true,attributeFilter:['style']});
  tryInit();
  window.addEventListener('pagehide',()=>{realtimeController?.abort();if(poll)clearInterval(poll);observer.disconnect();},{once:true});
})();
