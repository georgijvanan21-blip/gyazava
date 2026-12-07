/* ООО «Газява»: клиент общей CRM на Cloudflare Workers + D1. */
(function (global) {
  'use strict';
  const TOKEN_KEY = 'gazjava_server_session_v2';
  const PBKDF2_ITERATIONS = 600000;
  const base = String(global.GAZJAVA_CONFIG?.API_BASE_URL || '').replace(/\/+$/, '');
  let token = sessionStorage.getItem(TOKEN_KEY) || '';
  let lastEventId = 0;

  function bytesToHex(bytes) { return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, '0')).join(''); }
  function hexToBytes(hex) { return new Uint8Array((hex.match(/.{1,2}/g) || []).map(x => parseInt(x, 16))); }
  function randomHex(size = 16) { return bytesToHex(crypto.getRandomValues(new Uint8Array(size))); }

  async function deriveVerifier(password, saltHex) {
    if (String(password).length < 12) throw new Error('Используйте пароль не короче 12 символов.');
    if (String(password).length > 256) throw new Error('Пароль слишком длинный.');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: hexToBytes(saltHex), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, key, 256);
    return bytesToHex(bits);
  }
  async function makeProof(verifierHex, nonce) {
    const key = await crypto.subtle.importKey('raw', hexToBytes(verifierHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return bytesToHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(nonce)));
  }

  async function request(path, options = {}) {
    if (!base) throw new Error('Не настроен адрес Cloudflare Worker в assets/config.js.');
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (options.auth !== false && token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${base}${path}`, {
      method: options.method || 'GET', headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body), cache: 'no-store'
    });
    let payload = {};
    try { payload = await response.json(); } catch { /* empty response */ }
    if (!response.ok) {
      const error = new Error(payload.error || `Ошибка сервера (${response.status}).`);
      error.status = response.status; error.payload = payload; throw error;
    }
    return payload;
  }

  function setToken(value) {
    token = value || '';
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  }
  function wait(ms, signal) {
    return new Promise(resolve => {
      if (signal.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
      signal.addEventListener('abort', done, { once: true });
    });
  }

  async function subscribe(onEvent, signal) {
    // D1 events are polled every 15 seconds. This keeps real-time-like team sync
    // without requiring a paid WebSocket/Durable Objects product.
    if (!lastEventId) {
      const initial = await request('/api/events?since=latest');
      lastEventId = Number(initial.latestId || 0);
    }
    while (!signal.aborted) {
      try {
        const result = await request(`/api/events?since=${lastEventId}`);
        for (const event of result.events || []) {
          lastEventId = Math.max(lastEventId, Number(event.id) || 0);
          onEvent(event);
        }
      } catch (error) {
        if (error.status === 401) { onEvent({ type: 'session_expired' }); return; }
        throw error;
      }
      await wait(15000, signal);
    }
  }

  global.GazJavaCRM = {
    apiBase: base,
    hasToken: () => !!token,
    setToken,
    setupStatus: () => request('/api/setup-status', { auth: false }),
    setup: async (username, password, setupKey) => {
      const salt = randomHex(16);
      const passwordVerifier = await deriveVerifier(password, salt);
      const result = await request('/api/setup', { method: 'POST', auth: false, body: { username, setupKey, passwordSalt: salt, passwordVerifier } });
      setToken(result.token); return result;
    },
    login: async (username, password) => {
      const challenge = await request(`/api/login-challenge?username=${encodeURIComponent(username)}`, { auth: false });
      const verifier = await deriveVerifier(password, challenge.salt);
      const proof = await makeProof(verifier, challenge.nonce);
      const result = await request('/api/login', { method: 'POST', auth: false, body: { challengeId: challenge.challengeId, proof } });
      setToken(result.token); return result;
    },
    logout: async () => { try { await request('/api/auth/logout', { method: 'POST', body: {} }); } finally { setToken(''); } },
    me: () => request('/api/me'),
    createLead: lead => request('/api/leads', { method: 'POST', auth: false, body: lead }),
    getLeads: async () => (await request('/api/leads')).leads,
    updateLead: async (id, changes, expectedUpdatedAt) => (await request(`/api/leads/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: { ...changes, expectedUpdatedAt }
    })).lead,
    deleteLead: id => request(`/api/leads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    addDemoLead: async () => (await request('/api/leads/demo', { method: 'POST', body: {} })).lead,
    importLeads: async leads => (await request('/api/leads/import', { method: 'POST', body: { leads } })).imported,
    subscribe,
    getUsers: async () => (await request('/api/users')).users,
    createUser: async (username, password) => {
      const salt = randomHex(16);
      const passwordVerifier = await deriveVerifier(password, salt);
      return (await request('/api/users', { method: 'POST', body: { username, passwordSalt: salt, passwordVerifier } })).user;
    },
    setUserActive: async (id, active) => (await request(`/api/users/${id}`, { method: 'PATCH', body: { active } })).user
  };
})(window);
