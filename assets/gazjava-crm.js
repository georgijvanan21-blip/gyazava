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
