/* ООО «Газява»: browser-only client for Supabase Auth + Postgres + Realtime.
   No server code, service-role key, Worker or VPS is used by this client. */
(function (global) {
  'use strict';

  const cfg = global.GAZJAVA_CONFIG || {};
  const url = String(cfg.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(cfg.SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (!global.supabase?.createClient) {
    global.GazJavaCRMInitError = 'Не загрузилась библиотека Supabase JS. Проверьте подключение к CDN.';
    return;
  }
  if (!url || !key || url.includes('YOUR_PROJECT_REF') || key.includes('REPLACE_ME')) {
    global.GazJavaCRMInitError = 'Не заполнены SUPABASE_URL и SUPABASE_PUBLISHABLE_KEY в assets/config.js.';
    return;
  }

  const db = global.supabase.createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    realtime: { params: { eventsPerSecond: 10 } }
  });

  const STATUSES = ['Новая', 'В работе', 'Ожидает клиента', 'Подтверждена', 'Завершена', 'Отменена'];
  const enc = new TextEncoder();
  const hex = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
  const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
  async function sha256(value) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(value))); }
  function displayName(email) { return String(email || '').split('@')[0].replace(/[._-]+/g, ' ').trim() || 'Сотрудник'; }
  function throwIf(error) { if (error) throw new Error(error.message || 'Ошибка Supabase.'); }
  function mapLead(row) {
    return {
      id: row.id, name: row.name, phone: row.phone, service: row.service || '',
      date: row.desired_date || '', details: row.details || '', consent: row.consent,
      source: row.source || 'Сайт ООО «Газява»', status: row.status,
      note: row.note || '', createdAt: row.created_at, updatedAt: row.updated_at,
      createdBy: row.created_by || null, createdByName: row.created_by ? 'Сотрудник' : 'Посетитель сайта',
      updatedByName: '', demo: row.source === 'Тестовая заявка'
    };
  }
  function mapProfile(row) {
    return {
      id: row.id, email: row.email, username: row.display_name || row.email,
      role: row.role, is_active: row.is_active, created_at: row.created_at,
      last_login_at: null
    };
  }
  function mapSpecialist(row) {
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description || '',
      classic_price: Number(row.classic_price || 0),
      extras_note: row.extras_note || 'По допам — по договорённости',
      photo_path: row.photo_path || null,
      legacy_photo_path: row.legacy_photo_path || null,
      display_order: Number(row.display_order || 0),
      is_active: !!row.is_active,
      created_at: row.created_at,
      updated_at: row.updated_at
    };
  }
  async function removeStoredSpecialistPhoto(path) {
    if (!path) return;
    const { error } = await db.storage.from('specialist-photos').remove([path]);
    if (error) console.warn('Не удалось удалить временный файл фото:', error.message);
  }
  async function currentAuthUser() {
    const { data, error } = await db.auth.getUser();
    throwIf(error);
    if (!data.user) throw new Error('Сеанс не найден. Войдите в CRM.');
    return data.user;
  }
  async function profileFor(user) {
    const { data, error } = await db.from('profiles')
      .select('id,email,display_name,role,is_active,created_at')
      .eq('id', user.id).maybeSingle();
    throwIf(error);
    if (!data) throw new Error('Аккаунт ещё не активирован владельцем CRM. Используйте ссылку-приглашение или обратитесь к администратору.');
    if (!data.is_active) {
      await db.auth.signOut();
      throw new Error('Ваша учётная запись отключена администратором.');
    }
    if (!['admin', 'manager'].includes(data.role)) throw new Error('У вашей учётной записи пока нет роли CRM.');
    return mapProfile(data);
  }

  global.GazJavaCRM = {
    client: db,
    hasToken: () => false, // Supabase Auth manages and persists the session itself.
    hasSession: async () => { const { data, error } = await db.auth.getSession(); throwIf(error); return !!data.session; },
    setToken: () => {},
    setupStatus: async () => {
      const { data, error } = await db.rpc('gazjava_setup_status');
      throwIf(error);
      return { setupRequired: data === true };
    },
    setup: async (email, password, setupKey) => {
      email = String(email || '').trim().toLowerCase();
      if (!email.includes('@')) throw new Error('Укажите действующий email администратора.');
      if (String(password).length < 12) throw new Error('Используйте пароль не короче 12 символов.');
      const { data: sessionData, error: sessionError } = await db.auth.getSession();
      throwIf(sessionError);
      let authUser = sessionData.session?.user || null;
      if (authUser && String(authUser.email).toLowerCase() !== email) {
        throw new Error('В браузере уже выполнен вход под другим email. Выйдите и повторите настройку.');
      }
      if (!authUser) {
        const { data, error } = await db.auth.signUp({
          email, password,
          options: { data: { display_name: displayName(email) }, emailRedirectTo: location.href.split('#')[0] }
        });
        throwIf(error);
        if (!data.session) throw new Error('Аккаунт создан, но Supabase ожидает подтверждение email. Для первичной настройки временно отключите Confirm email в Authentication → Sign In / Providers → Email.');
        authUser = data.user;
      }
      const { error: claimError } = await db.rpc('gazjava_claim_first_admin', {
        p_setup_key: String(setupKey || ''), p_display_name: displayName(email)
      });
      throwIf(claimError);
      return { user: await profileFor(authUser) };
    },
    login: async (email, password) => {
      const { data, error } = await db.auth.signInWithPassword({ email: String(email || '').trim().toLowerCase(), password });
      throwIf(error);
      return { user: await profileFor(data.user) };
    },
    logout: async () => { const { error } = await db.auth.signOut(); throwIf(error); },
    me: async () => {
      const user = await currentAuthUser();
      return { user: await profileFor(user) };
    },
    createLead: async lead => {
      // A filled honeypot is treated as accepted but not stored.
      if (String(lead.website || '').trim()) return { id: 'GZ-RECEIVED' };
      if (!lead.consent) throw new Error('Необходимо согласие на обработку контактных данных.');
      const row = {
        name: String(lead.name || '').trim().slice(0, 100),
        phone: String(lead.phone || '').trim().slice(0, 60),
        service: String(lead.service || '').trim().slice(0, 160),
        desired_date: lead.date || null,
        details: String(lead.details || '').trim().slice(0, 3000),
        consent: true,
        source: String(lead.source || 'Сайт ООО «Газява»').slice(0, 120)
      };
      if (row.name.length < 2 || row.phone.length < 3) throw new Error('Проверьте имя и телефон.');
      const { error } = await db.from('leads').insert(row);
      throwIf(error);
      return { id: 'GZ-RECEIVED' };
    },
    getLeads: async () => {
      const { data, error } = await db.from('leads').select('*').order('created_at', { ascending: false }).limit(2000);
      throwIf(error);
      return (data || []).map(mapLead);
    },
    updateLead: async (id, changes, expectedUpdatedAt) => {
      const patch = {};
      if (Object.hasOwn(changes, 'status')) {
        if (!STATUSES.includes(changes.status)) throw new Error('Недопустимый статус заявки.');
        patch.status = changes.status;
      }
      if (Object.hasOwn(changes, 'note')) patch.note = String(changes.note || '').slice(0, 1000);
      if (!Object.keys(patch).length) throw new Error('Нет изменений для сохранения.');
      let query = db.from('leads').update(patch).eq('id', id);
      if (expectedUpdatedAt) query = query.eq('updated_at', expectedUpdatedAt);
      const { data, error } = await query.select('*').maybeSingle();
      throwIf(error);
      if (!data) throw new Error('Конфликт изменений: заявку уже изменил другой сотрудник. Список обновлён, повторите действие.');
      return mapLead(data);
    },
    deleteLead: async id => { const { error } = await db.from('leads').delete().eq('id', id); throwIf(error); },
    addDemoLead: async () => {
      const user = await currentAuthUser();
      const { error } = await db.from('leads').insert({
        name: 'Тестовая заявка', phone: '+7 900 000-00-00', service: 'Проверка CRM',
        details: 'Демонстрационная запись. Её можно удалить.', consent: true,
        source: 'Тестовая заявка', created_by: user.id
      });
      throwIf(error);
    },
    importLeads: async leads => {
      if (!Array.isArray(leads)) throw new Error('Файл должен содержать массив заявок.');
      const rows = leads.slice(0, 500).filter(x => x && x.name && x.phone).map(x => ({
        name: String(x.name).slice(0,100), phone: String(x.phone).slice(0,60),
        service: String(x.service || '').slice(0,160), desired_date: /^\d{4}-\d{2}-\d{2}$/.test(String(x.date || '')) ? x.date : null,
        details: String(x.details || '').slice(0,3000), source: String(x.source || 'Импорт CRM').slice(0,120),
        status: STATUSES.includes(x.status) ? x.status : 'Новая', note: String(x.note || '').slice(0,1000)
      }));
      if (!rows.length) return 0;
      const { data, error } = await db.rpc('gazjava_import_leads', { p_leads: rows });
      throwIf(error);
      return Number(data) || 0;
    },
    subscribe: async (onEvent, signal) => {
      const channel = db.channel(`gazjava-crm-${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'leads' }, payload => {
          onEvent({ type: 'lead_changed', payload });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, payload => {
          onEvent({ type: 'users_changed', payload });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'specialists' }, payload => {
          onEvent({ type: 'specialists_changed', payload });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'specialist_comments' }, payload => {
          onEvent({ type: 'specialist_comment_changed', payload });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'site_content' }, payload => {
          onEvent({ type: 'site_content_changed', payload });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mfc_orders' }, payload => {
          onEvent({ type: 'mfc_order_changed', payload });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mfc_menu_categories' }, payload => {
          onEvent({ type: 'mfc_menu_changed', payload });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mfc_menu_items' }, payload => {
          onEvent({ type: 'mfc_menu_changed', payload });
        });
      signal?.addEventListener('abort', () => { db.removeChannel(channel); }, { once: true });
      return new Promise((resolve, reject) => {
        channel.subscribe(status => {
          if (status === 'SUBSCRIBED') resolve();
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(new Error(`Supabase Realtime: ${status}`));
        });
      });
    },
    getUsers: async () => {
      const { data, error } = await db.from('profiles')
        .select('id,email,display_name,role,is_active,created_at')
        .in('role', ['admin','manager']).order('created_at', { ascending: true });
      throwIf(error);
      return (data || []).map(mapProfile);
    },
    getSpecialists: async (includeInactive = false) => {
      let query = db.from('specialists').select('*').order('display_order', { ascending: true }).order('name', { ascending: true });
      if (!includeInactive) query = query.eq('is_active', true);
      const { data, error } = await query;
      throwIf(error);
      return (data || []).map(mapSpecialist);
    },
    specialistPhotoUrl: specialist => {
      if (specialist?.photo_path) {
        return db.storage.from('specialist-photos').getPublicUrl(specialist.photo_path).data.publicUrl;
      }
      if (specialist?.legacy_photo_path) {
        return new URL(`assets/${encodeURIComponent(specialist.legacy_photo_path)}`, location.href).toString();
      }
      return '';
    },
    uploadSpecialistPhoto: async file => {
      if (!(file instanceof Blob)) throw new Error('Выберите файл изображения.');
      if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Поддерживаются только JPG, PNG и WebP.');
      if (file.size > 5 * 1024 * 1024) throw new Error('Размер изображения не должен превышать 5 МБ.');
      const ext = ({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'})[file.type];
      const path = `${Date.now()}-${randomToken().slice(0,20)}.${ext}`;
      const { data, error } = await db.storage.from('specialist-photos').upload(path, file, {
        cacheControl: '3600', upsert: false, contentType: file.type
      });
      throwIf(error);
      return data.path;
    },
    createSpecialist: async specialist => {
      await currentAuthUser();
      const name = String(specialist.name || '').trim().slice(0,100);
      const price = Number(specialist.classic_price);
      if (name.length < 2) throw new Error('Имя должно содержать не менее двух символов.');
      if (!Number.isFinite(price) || price < 0 || price > 100000000) throw new Error('Проверьте стоимость.');
      const row = {
        slug: `specialist-${randomToken().slice(0,16)}`,
        name,
        description: String(specialist.description || '').trim().slice(0,600),
        classic_price: price,
        extras_note: String(specialist.extras_note || '').trim().slice(0,240),
        photo_path: specialist.photo_path || null,
        legacy_photo_path: null,
        display_order: Math.max(0, Math.min(100000, Math.trunc(Number(specialist.display_order) || 0))),
        is_active: specialist.is_active !== false
      };
      const { data, error } = await db.from('specialists').insert(row).select('id,slug,name,description,classic_price,extras_note,photo_path,legacy_photo_path,display_order,is_active,created_at,updated_at').single();
      if (error) { if (row.photo_path) await removeStoredSpecialistPhoto(row.photo_path); throwIf(error); }
      return mapSpecialist(data);
    },
    updateSpecialist: async (id, specialist) => {
      await currentAuthUser();
      const { data: oldRow, error: oldError } = await db.from('specialists').select('photo_path').eq('id', id).single();
      throwIf(oldError);
      const patch = {
        name: String(specialist.name || '').trim().slice(0,100),
        description: String(specialist.description || '').trim().slice(0,600),
        classic_price: Number(specialist.classic_price),
        extras_note: String(specialist.extras_note || '').trim().slice(0,240),
        display_order: Math.max(0, Math.min(100000, Math.trunc(Number(specialist.display_order) || 0))),
        is_active: specialist.is_active !== false
      };
      if (Object.hasOwn(specialist, 'photo_path')) {
        patch.photo_path = specialist.photo_path || null;
        patch.legacy_photo_path = null;
      }
      if (patch.name.length < 2) throw new Error('Имя должно содержать не менее двух символов.');
      if (!Number.isFinite(patch.classic_price) || patch.classic_price < 0 || patch.classic_price > 100000000) throw new Error('Проверьте стоимость.');
      const { data, error } = await db.from('specialists').update(patch).eq('id', id).select('id,slug,name,description,classic_price,extras_note,photo_path,legacy_photo_path,display_order,is_active,created_at,updated_at').single();
      if (error) {
        if (patch.photo_path && patch.photo_path !== oldRow.photo_path) await removeStoredSpecialistPhoto(patch.photo_path);
        throwIf(error);
      }
      if (oldRow.photo_path && Object.hasOwn(patch, 'photo_path') && oldRow.photo_path !== patch.photo_path) {
        await removeStoredSpecialistPhoto(oldRow.photo_path);
      }
      return mapSpecialist(data);
    },
    setSpecialistActive: async (id, active) => {
      await currentAuthUser();
      const { error } = await db.from('specialists').update({ is_active: !!active }).eq('id', id);
      throwIf(error);
    },
    deleteSpecialist: async id => {
      const { data: oldRow, error: readError } = await db.from('specialists').select('photo_path').eq('id', id).single();
      throwIf(readError);
      const { error } = await db.from('specialists').delete().eq('id', id);
      throwIf(error);
      if (oldRow.photo_path) {
        const { error: storageError } = await db.storage.from('specialist-photos').remove([oldRow.photo_path]);
        if (storageError) console.warn('Карточка удалена, но прежнее фото не удалось удалить:', storageError.message);
      }
    },
    importLegacySpecialistPhotos: async () => {
      await currentAuthUser();
      const specialists = await global.GazJavaCRM.getSpecialists(true);
      let uploaded = 0;
      const errors = [];
      for (const specialist of specialists) {
        if (specialist.photo_path || !specialist.legacy_photo_path) continue;
        try {
          const imageUrl = new URL(`assets/${encodeURIComponent(specialist.legacy_photo_path)}`, location.href);
          const response = await fetch(imageUrl.toString());
          if (!response.ok) throw new Error(`Не удалось загрузить исходный файл (${response.status}).`);
          const blob = await response.blob();
          const file = new File([blob], specialist.legacy_photo_path, { type: blob.type || 'image/webp' });
          const path = await global.GazJavaCRM.uploadSpecialistPhoto(file);
          const { error } = await db.from('specialists').update({ photo_path: path, legacy_photo_path: null }).eq('id', specialist.id);
          if (error) { await removeStoredSpecialistPhoto(path); throwIf(error); }
          uploaded += 1;
        } catch (error) {
          errors.push(`${specialist.name}: ${error.message}`);
        }
      }
      return { uploaded, errors };
    },
    subscribeSpecialists: async (onChange, signal) => {
      const channel = db.channel(`gazjava-specialists-${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'specialists' }, payload => onChange(payload));
      signal?.addEventListener('abort', () => { db.removeChannel(channel); }, { once: true });
      return new Promise((resolve, reject) => {
        channel.subscribe(status => {
          if (status === 'SUBSCRIBED') resolve();
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(new Error(`Supabase Realtime специалистов: ${status}`));
        });
      });
    },
    getApprovedSpecialistComments: async specialistIds => {
      const ids = Array.isArray(specialistIds) ? specialistIds.filter(Boolean).slice(0, 100) : [];
      if (!ids.length) return [];
      const { data, error } = await db.from('specialist_comments')
        .select('id,specialist_id,author_name,body,created_at')
        .eq('status', 'approved')
        .in('specialist_id', ids)
        .order('created_at', { ascending: false })
        .limit(500);
      throwIf(error);
      return data || [];
    },
    submitSpecialistComment: async payload => {
      // Honeypot: accept silently so simple automated form fillers do not learn the field name.
      if (String(payload?.website || '').trim()) return { accepted: true };
      const specialistId = String(payload?.specialistId || '').trim();
      const authorName = String(payload?.authorName || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      const body = String(payload?.body || '').trim().slice(0, 1200);
      if (!specialistId) throw new Error('Не выбран специалист. Обновите страницу.');
      if (authorName.length < 2) throw new Error('Укажите имя или псевдоним (не менее 2 символов).');
      if (body.length < 5) throw new Error('Комментарий должен содержать не менее 5 символов.');
      if (body.length > 1200) throw new Error('Комментарий слишком длинный.');
      const { error } = await db.from('specialist_comments').insert({
        specialist_id: specialistId,
        author_name: authorName,
        body
        // status is intentionally omitted: PostgreSQL always assigns `pending`.
      });
      throwIf(error);
      return { accepted: true, moderated: true };
    },
    getSpecialistCommentsForModeration: async status => {
      await currentAuthUser();
      let query = db.from('specialist_comments')
        .select('id,specialist_id,author_name,body,status,created_at,moderated_at')
        .order('created_at', { ascending: false }).limit(1000);
      if (['pending', 'approved', 'rejected'].includes(status)) query = query.eq('status', status);
      const { data, error } = await query;
      throwIf(error);
      return data || [];
    },
    moderateSpecialistComment: async (id, status) => {
      if (!['approved', 'rejected'].includes(status)) throw new Error('Недопустимый статус модерации.');
      await currentAuthUser();
      const { data, error } = await db.from('specialist_comments')
        .update({ status })
        .eq('id', id).select('id,status').maybeSingle();
      throwIf(error);
      if (!data) throw new Error('Комментарий не найден или у вас нет прав на модерацию.');
      return data;
    },
    deleteSpecialistComment: async id => {
      await currentAuthUser();
      const { error } = await db.from('specialist_comments').delete().eq('id', id);
      throwIf(error);
    },
    subscribeSpecialistComments: async (onChange, signal) => {
      const channel = db.channel(`gazjava-comments-public-${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'specialist_comments' }, payload => onChange(payload));
      signal?.addEventListener('abort', () => { db.removeChannel(channel); }, { once: true });
      return new Promise((resolve, reject) => {
        channel.subscribe(status => {
          if (status === 'SUBSCRIBED') resolve();
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(new Error(`Supabase Realtime комментариев: ${status}`));
        });
      });
    },
    getSiteContent: async contentKey => {
      const allowed = ['pitbike', 'dogs', 'packages'];
      if (!allowed.includes(String(contentKey))) throw new Error('Неизвестный блок сайта.');
      const { data, error } = await db.from('site_content')
        .select('content_key,content,updated_at')
        .eq('content_key', String(contentKey)).maybeSingle();
      throwIf(error);
      return data ? { key: data.content_key, content: data.content, updatedAt: data.updated_at } : null;
    },
    getAllSiteContent: async () => {
      const { data, error } = await db.from('site_content')
        .select('content_key,content,updated_at')
        .in('content_key', ['pitbike', 'dogs', 'packages']);
      throwIf(error);
      return Object.fromEntries((data || []).map(row => [row.content_key, { key: row.content_key, content: row.content, updatedAt: row.updated_at }]));
    },
    saveSiteContent: async (contentKey, content) => {
      const allowed = ['pitbike', 'dogs', 'packages'];
      if (!allowed.includes(String(contentKey))) throw new Error('Неизвестный блок сайта.');
      const user = await currentAuthUser();
      const profile = await profileFor(user);
      if (profile.role !== 'admin') throw new Error('Редактировать содержимое сайта может только администратор.');
      if (!content || typeof content !== 'object' || Array.isArray(content)) throw new Error('Некорректное содержимое блока.');
      const { data, error } = await db.from('site_content')
        .upsert({ content_key: String(contentKey), content, updated_by: user.id }, { onConflict: 'content_key' })
        .select('content_key,content,updated_at').single();
      throwIf(error);
      return { key: data.content_key, content: data.content, updatedAt: data.updated_at };
    },
    subscribeSiteContent: async (onChange, signal) => {
      const channel = db.channel(`gazjava-site-content-${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'site_content' }, payload => onChange(payload));
      signal?.addEventListener('abort', () => { db.removeChannel(channel); }, { once: true });
      return new Promise((resolve, reject) => {
        channel.subscribe(status => {
          if (status === 'SUBSCRIBED') resolve();
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(new Error(`Supabase Realtime содержимого сайта: ${status}`));
        });
      });
    },
    siteContentImageUrl: path => {
      const value = String(path || '').trim();
      if (!value) return '';
      if (/^(https?:|data:|blob:)/i.test(value)) return value;
      if (value.startsWith('assets/')) return new URL(value, location.href).toString();
      return db.storage.from('site-content-media').getPublicUrl(value).data.publicUrl;
    },
    uploadSiteContentPhoto: async (file, folder = 'media') => {
      const user = await currentAuthUser();
      const profile = await profileFor(user);
      if (profile.role !== 'admin') throw new Error('Загружать файлы может только администратор.');
      if (!(file instanceof Blob)) throw new Error('Выберите файл изображения.');
      if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Поддерживаются только JPG, PNG и WebP.');
      if (file.size > 8 * 1024 * 1024) throw new Error('Размер изображения не должен превышать 8 МБ.');
      const ext = ({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'})[file.type];
      const safeFolder = String(folder || 'media').replace(/[^a-z0-9_-]/gi, '').slice(0, 30) || 'media';
      const path = `${safeFolder}/${Date.now()}-${randomToken().slice(0,20)}.${ext}`;
      const { data, error } = await db.storage.from('site-content-media').upload(path, file, {
        cacheControl: '3600', upsert: false, contentType: file.type
      });
      throwIf(error);
      return data.path;
    },
    deleteSiteContentPhoto: async path => {
      const value = String(path || '').trim();
      if (!value || value.startsWith('assets/')) return;
      const user = await currentAuthUser();
      const profile = await profileFor(user);
      if (profile.role !== 'admin') throw new Error('Удалять файлы может только администратор.');
      const { error } = await db.storage.from('site-content-media').remove([value]);
      throwIf(error);
    },
    createUser: async email => {
      email = String(email || '').trim().toLowerCase();
      if (!email.includes('@')) throw new Error('Укажите корректный email сотрудника.');
      const token = randomToken();
      const tokenHash = await sha256(token);
      const { data, error } = await db.rpc('gazjava_create_manager_invite', {
        p_email: email, p_token_hash: tokenHash
      });
      throwIf(error);
      const inviteUrl = new URL('crm.html', location.href);
      inviteUrl.search = '';
      inviteUrl.hash = '';
      inviteUrl.searchParams.set('invite', token);
      return { email, url: inviteUrl.toString(), expiresAt: data };
    },
    inviteInfo: async token => {
      const { data, error } = await db.rpc('gazjava_invite_status', { p_token: token });
      throwIf(error); return data;
    },
    signupManager: async (email, password, token) => {
      const info = await global.GazJavaCRM.inviteInfo(token);
      email = String(email || '').trim().toLowerCase();
      if (email !== String(info.email).toLowerCase()) throw new Error('Email не совпадает с адресом приглашения.');
      if (String(password).length < 12) throw new Error('Используйте пароль не короче 12 символов.');
      const { data, error } = await db.auth.signUp({
        email, password,
        options: { data: { display_name: displayName(email) }, emailRedirectTo: location.href }
      });
      throwIf(error);
      if (!data.session) return { awaitingEmailConfirmation: true };
      const { error: claimError } = await db.rpc('gazjava_claim_manager_invite', {
        p_token: token, p_display_name: displayName(email)
      });
      throwIf(claimError);
      return { user: await profileFor(data.user) };
    },
    claimManagerInvite: async token => {
      const user = await currentAuthUser();
      const { error } = await db.rpc('gazjava_claim_manager_invite', {
        p_token: token, p_display_name: displayName(user.email)
      });
      throwIf(error);
      return { user: await profileFor(user) };
    },
    setUserActive: async (id, active) => {
      const { error } = await db.rpc('gazjava_set_user_active', { p_user_id: id, p_active: active });
      throwIf(error);
    }
  };
})(window);
