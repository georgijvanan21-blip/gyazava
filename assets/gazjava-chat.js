(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const config = window.GAZJAVA_CONFIG || {};
  const messagesEl = $('messages');
  const statusEl = $('chatStatus');
  const noticeEl = $('notice');
  const sendBtn = $('sendButton');
  const nicknameInput = $('nickname');
  const messageInput = $('message');
  const NICK_KEY = 'gazjava_emo_chat_nickname_v1';
  const clientFactory = window.supabase?.createClient;
  let client = null;
  let currentUid = null;
  let adminMode = false;
  let channel = null;
  let lastMessageIds = new Set();

  function setStatus(message, bad = false) {
    statusEl.textContent = message;
    statusEl.style.color = bad ? '#ff9d9d' : '#b9aabc';
  }
  function setNotice(message, bad = false) {
    noticeEl.textContent = message;
    noticeEl.classList.toggle('error', bad);
  }
  function formatTime(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function addMessage(row, atEnd = true) {
    if (!row?.id || lastMessageIds.has(row.id)) return;
    lastMessageIds.add(row.id);
    const item = document.createElement('article');
    item.className = `msg${row.user_id === currentUid ? ' mine' : ''}`;
    item.dataset.messageId = row.id;

    const head = document.createElement('div');
    head.className = 'msg-top';
    const name = document.createElement('span');
    name.className = 'msg-name';
    name.textContent = String(row.nickname || 'Гость');
    const time = document.createElement('time');
    time.className = 'msg-time';
    time.dateTime = row.created_at || '';
    time.textContent = formatTime(row.created_at);
    head.append(name, time);

    if (adminMode) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'msg-delete';
      del.textContent = 'удалить';
      del.setAttribute('aria-label', 'Удалить сообщение');
      del.addEventListener('click', () => deleteMessage(row.id, item));
      head.append(del);
    }

    const body = document.createElement('div');
    body.className = 'msg-body';
    body.textContent = String(row.body || '');
    item.append(head, body);
    if (atEnd) messagesEl.append(item);
    else messagesEl.prepend(item);
  }

  async function loadMessages() {
    const { data, error } = await client
      .from('community_messages')
      .select('id,nickname,body,created_at')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    const wasNearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
    messagesEl.replaceChildren();
    lastMessageIds = new Set();
    const rows = (data || []).reverse();
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Пока тихо. Напиши первое сообщение и поздоровайся.';
      messagesEl.append(empty);
    } else {
      rows.forEach(row => addMessage(row));
    }
    if (wasNearBottom || !messagesEl.dataset.loaded) messagesEl.scrollTop = messagesEl.scrollHeight;
    messagesEl.dataset.loaded = '1';
    $('onlineLabel').textContent = 'общая комната';
  }

  async function deleteMessage(id, item) {
    if (!confirm('Удалить это сообщение из общего чата?')) return;
    const { error } = await client.rpc('gazjava_admin_delete_chat_message', { p_message_id: id });
    if (error) {
      setNotice(error.message || 'Не удалось удалить сообщение.', true);
      return;
    }
    item.remove();
    lastMessageIds.delete(id);
    setNotice('Сообщение удалено модератором.');
  }

  async function ensureSession() {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    let session = data?.session;
    if (!session) {
      const result = await client.auth.signInAnonymously();
      if (result.error) throw result.error;
      session = result.data?.session;
    }
    if (!session?.user?.id) throw new Error('Supabase не создал гостевую сессию.');
    currentUid = session.user.id;
    return session;
  }

  async function init() {
    if (!config.SUPABASE_URL || config.SUPABASE_URL.includes('YOUR_PROJECT_REF') || !config.SUPABASE_PUBLISHABLE_KEY || config.SUPABASE_PUBLISHABLE_KEY.includes('REPLACE_ME')) {
      throw new Error('Сначала укажи URL и публичный ключ Supabase в assets/config.js.');
    }
    if (!clientFactory) throw new Error('Не загрузилась библиотека Supabase JS. Обнови страницу или проверь подключение к CDN.');
    client = clientFactory(config.SUPABASE_URL, config.SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    const savedNick = localStorage.getItem(NICK_KEY) || '';
    nicknameInput.value = savedNick;
    await ensureSession();
    const adminResult = await client.rpc('gazjava_chat_is_admin');
    adminMode = !adminResult.error && adminResult.data === true;
    await loadMessages();

    channel = client.channel('gazjava-community-chat')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'community_messages' }, payload => {
        if (messagesEl.querySelector('.empty')) messagesEl.replaceChildren();
        const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 140;
        addMessage(payload.new);
        if (nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'community_messages' }, payload => {
        const id = payload.old?.id;
        const item = id ? messagesEl.querySelector(`[data-message-id="${CSS.escape(id)}"]`) : null;
        if (item) item.remove();
        if (id) lastMessageIds.delete(id);
      })
      .subscribe((state) => {
        if (state === 'SUBSCRIBED') setStatus('Ты в комнате. Сообщения синхронизируются между устройствами.');
        else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') setStatus('Потеряно соединение с чатом. Переподключаемся…', true);
      });

    $('messageForm').addEventListener('submit', async event => {
      event.preventDefault();
      const nickname = nicknameInput.value.trim();
      const body = messageInput.value.trim();
      if (nickname.length < 2 || nickname.length > 28) {
        setNotice('Ник должен содержать от 2 до 28 символов.', true);
        nicknameInput.focus();
        return;
      }
      if (!body || body.length > 700) {
        setNotice('Сообщение должно содержать от 1 до 700 символов.', true);
        messageInput.focus();
        return;
      }
      sendBtn.disabled = true;
      sendBtn.textContent = 'Отправляем…';
      try {
        localStorage.setItem(NICK_KEY, nickname);
        const { error } = await client.rpc('gazjava_send_community_message', { p_nickname: nickname, p_body: body });
        if (error) throw error;
        messageInput.value = '';
        setNotice('Сообщение отправлено. Оно появится у всех участников чата.');
        messageInput.focus();
      } catch (error) {
        setNotice(error?.message || 'Не удалось отправить сообщение.', true);
      } finally {
        sendBtn.disabled = false;
        sendBtn.textContent = 'Отправить ↗';
      }
    });
    nicknameInput.addEventListener('change', () => localStorage.setItem(NICK_KEY, nicknameInput.value.trim()));
  }

  init().catch(error => {
    console.error('GazJava chat init error:', error);
    setStatus(error?.message || 'Не удалось подключить чат.', true);
    messagesEl.replaceChildren();
    const message = document.createElement('div');
    message.className = 'empty';
    message.textContent = error?.message?.includes('Anonymous') || error?.message?.includes('anonymous')
      ? 'Включи Anonymous Sign-Ins в Supabase → Authentication → Sign In / Providers, затем обнови страницу.'
      : (error?.message || 'Чат временно недоступен.');
    messagesEl.append(message);
    $('onlineLabel').textContent = 'нет соединения';
  });

  window.addEventListener('pagehide', () => {
    if (channel && client) client.removeChannel(channel);
  }, { once: true });
})();
