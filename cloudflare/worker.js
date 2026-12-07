const STATUSES = new Set(['Новая', 'В работе', 'Ожидает клиента', 'Подтверждена', 'Завершена', 'Отменена']);
const SESSION_DAYS = 7;
const MAX_BODY_BYTES = 512 * 1024;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
  });
}
function text(value, max, required = false) {
  const out = String(value ?? '').trim();
  if (required && !out) throw new Error('Заполните обязательные поля.');
  if (out.length > max) throw new Error(`Слишком длинное значение: максимум ${max} символов.`);
  return out;
}
function bytesToHex(bytes) { return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, '0')).join(''); }
function hexToBytes(hex) { return new Uint8Array((hex.match(/.{1,2}/g) || []).map(x => parseInt(x, 16))); }
function randomToken(size = 36) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
async function sha256(value) { return bytesToHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))); }
async function hmacProof(verifierHex, nonce) {
  const key = await crypto.subtle.importKey('raw', hexToBytes(verifierHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return bytesToHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(nonce)));
}
function constantTimeEqual(a, b) {
  const aa = new TextEncoder().encode(String(a));
  const bb = new TextEncoder().encode(String(b));
  if (aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}
function nowIso() { return new Date().toISOString(); }
function makeLeadId() {
  const date = nowIso().slice(0, 10).replaceAll('-', '');
  const suffix = randomToken(5).replace(/[-_]/g, '').slice(0, 6).toUpperCase();
  return `GZ-${date}-${suffix}`;
}
function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim().replace(/\/$/, '')).filter(Boolean);
  const headers = {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
  };
  if (!origin) return { ok: true, headers };
  if (!allowed.includes(origin.replace(/\/$/, ''))) return { ok: false, headers };
  headers['Access-Control-Allow-Origin'] = origin;
  return { ok: true, headers };
}
async function readBody(request) {
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new Error('API принимает данные только в формате application/json.');
  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_BODY_BYTES) throw new Error('Размер запроса превышает допустимый предел.');
  let value;
  try { value = JSON.parse(new TextDecoder().decode(raw)); }
  catch { throw new Error('Переданы некорректные данные JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Ожидается JSON-объект.');
  return value;
}
async function auth(request, env) {
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(`SELECT u.id, u.username, u.role, u.is_active, s.expires_at
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).bind(tokenHash).first();
  if (!row) return null;
  if (!row.is_active || row.expires_at <= nowIso()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(tokenHash).run();
    return null;
  }
  return { id: row.id, username: row.username, role: row.role };
}
function userError(user) {
  if (!user) return json({ error: 'Сеанс истёк. Войдите в CRM повторно.' }, 401);
  if (user.role !== 'admin') return json({ error: 'Недостаточно прав для этой операции.' }, 403);
  return null;
}
async function rateAllowed(env, key, limit, windowSeconds) {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(now / windowSeconds) * windowSeconds;
  const row = await env.DB.prepare(`INSERT INTO rate_limits(key, window_start, count) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET
      count=CASE WHEN rate_limits.window_start < excluded.window_start THEN 1 ELSE rate_limits.count+1 END,
      window_start=CASE WHEN rate_limits.window_start < excluded.window_start THEN excluded.window_start ELSE rate_limits.window_start END
    RETURNING count`).bind(key, windowStart).first();
  return Number(row?.count || 0) <= limit;
}
async function rateKey(request, prefix) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  return `${prefix}:${(await sha256(ip)).slice(0, 32)}`;
}
async function insertEvent(env, type, leadId = null) {
  await env.DB.prepare('INSERT INTO events(type, lead_id, created_at) VALUES(?,?,?)').bind(type, leadId, nowIso()).run();
  // The event log is only a sync cursor, not an audit archive.
  await env.DB.prepare('DELETE FROM events WHERE id < (SELECT MAX(id)-2000 FROM events)').run();
}
function leadFromRow(row) {
  return {
    id: row.id, name: row.name, phone: row.phone, service: row.service, date: row.date,
    details: row.details, status: row.status, note: row.note, consent: !!row.consent,
    source: row.source, demo: !!row.demo, createdAt: row.created_at, updatedAt: row.updated_at,
    createdBy: row.created_by, updatedBy: row.updated_by,
    createdByName: row.createdByName || 'Посетитель сайта', updatedByName: row.updatedByName || ''
  };
}
async function getLead(env, id) {
  const row = await env.DB.prepare(`SELECT l.*, cu.username AS createdByName, uu.username AS updatedByName
    FROM leads l LEFT JOIN users cu ON cu.id=l.created_by LEFT JOIN users uu ON uu.id=l.updated_by WHERE l.id=?`).bind(id).first();
  return row ? leadFromRow(row) : null;
}
async function addLead(env, data, createdBy = null, forceDemo = false) {
  const name = text(data.name, 100, true);
  const phone = text(data.phone, 40, true);
  const service = text(data.service, 160);
  const date = text(data.date, 10);
  const details = text(data.details, 3000);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Проверьте формат желаемой даты.');
  const id = text(data.id, 48) || makeLeadId();
  if (!/^[A-Za-z0-9_-]{3,48}$/.test(id)) throw new Error('Некорректный идентификатор заявки.');
  const now = nowIso();
  await env.DB.prepare(`INSERT INTO leads(id,name,phone,service,date,details,status,note,consent,source,demo,created_at,updated_at,created_by,updated_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, name, phone, service, date, details, 'Новая', '', data.consent === true ? 1 : 0,
      text(data.source, 120) || 'Сайт ООО «Газява»', forceDemo || data.demo ? 1 : 0, now, now, createdBy, createdBy
    ).run();
  await insertEvent(env, 'lead_created', id);
  return await getLead(env, id);
}
async function loginSession(env, userId) {
  const token = randomToken(36);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)')
    .bind(await sha256(token), userId, expiresAt, nowIso()).run();
  return { token, expiresAt };
}
async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  if (method === 'GET' && path === '/api/health') {
    await env.DB.prepare('SELECT 1 AS ok').first();
    return json({ ok: true, database: 'sqlite-d1', storage: 'cloudflare' });
  }
  if (method === 'GET' && path === '/api/setup-status') {
    const row = await env.DB.prepare('SELECT setup_complete FROM system_state WHERE id=1').first();
    const users = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    return json({ setupRequired: !row?.setup_complete && Number(users?.n || 0) === 0 });
  }
  if (method === 'POST' && path === '/api/setup') {
    if (!env.SETUP_KEY) return json({ error: 'Первичная настройка не сконфигурирована администратором Cloudflare.' }, 503);
    if (!await rateAllowed(env, await rateKey(request, 'setup'), 8, 900)) return json({ error: 'Слишком много попыток первичной настройки. Попробуйте позже.' }, 429);
    const body = await readBody(request);
    if (!constantTimeEqual(body.setupKey || '', env.SETUP_KEY)) return json({ error: 'Неверный ключ первичной настройки.' }, 403);
    const username = text(body.username, 32, true).toLowerCase();
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) return json({ error: 'Логин: 3–32 символа, латиница, цифры, точка, дефис или подчёркивание.' }, 400);
    const salt = text(body.passwordSalt, 32, true).toLowerCase();
    const digest = text(body.passwordVerifier, 64, true).toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{64}$/.test(digest)) return json({ error: 'Не удалось подготовить безопасные данные пароля. Обновите страницу и повторите.' }, 400);
    const created = nowIso();
    // One atomic D1 batch: only the request that flips setup_complete from 0 to 1 can insert the first admin.
    const results = await env.DB.batch([
      env.DB.prepare('UPDATE system_state SET setup_complete=1 WHERE id=1 AND setup_complete=0'),
      env.DB.prepare(`INSERT INTO users(username,password_salt,password_hash,role,is_active,created_at)
        SELECT ?,?,?, 'admin',1,? WHERE (SELECT setup_complete FROM system_state WHERE id=1)=1
        AND (SELECT COUNT(*) FROM users)=0 RETURNING id,username,role`).bind(username, salt, digest, created)
    ]);
    const user = results?.[1]?.results?.[0];
    if (!user) return json({ error: 'Первичная настройка уже выполнена. Войдите под существующим аккаунтом.' }, 409);
    const session = await loginSession(env, user.id);
    return json({ token: session.token, expiresAt: session.expiresAt, user }, 201);
  }
  if (method === 'GET' && path === '/api/login-challenge') {
    const key = await rateKey(request, 'login');
    if (!await rateAllowed(env, key, 12, 900)) return json({ error: 'Слишком много попыток входа. Попробуйте через 15 минут.' }, 429);
    const username = text(url.searchParams.get('username'), 32, true);
    const row = await env.DB.prepare('SELECT password_salt FROM users WHERE username=? COLLATE NOCASE AND is_active=1').bind(username).first();
    const salt = row?.password_salt || bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
    const challengeId = randomToken(32);
    const nonce = randomToken(32);
    await env.DB.prepare('INSERT INTO login_challenges(challenge_hash,username,nonce,salt,expires_at) VALUES(?,?,?,?,?)')
      .bind(await sha256(challengeId), username, nonce, salt, new Date(Date.now() + 120000).toISOString()).run();
    await env.DB.prepare('DELETE FROM login_challenges WHERE expires_at < ?').bind(nowIso()).run();
    return json({ challengeId, nonce, salt });
  }
  if (method === 'POST' && path === '/api/login') {
    const body = await readBody(request);
    const challengeId = text(body.challengeId, 128, true);
    const proof = text(body.proof, 64, true).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(proof)) return json({ error: 'Неверный логин или пароль.' }, 401);
    const challengeHash = await sha256(challengeId);
    // DELETE ... RETURNING consumes each challenge atomically and prevents replay.
    const challenge = await env.DB.prepare('DELETE FROM login_challenges WHERE challenge_hash=? AND expires_at>? RETURNING username,nonce,expires_at').bind(challengeHash, nowIso()).first();
    if (!challenge) return json({ error: 'Проверка входа устарела. Повторите вход.' }, 401);
    const row = await env.DB.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').bind(challenge.username).first();
    if (!row || !row.is_active) return json({ error: 'Неверный логин или пароль.' }, 401);
    const expectedProof = await hmacProof(row.password_hash, challenge.nonce);
    if (!constantTimeEqual(proof, expectedProof)) return json({ error: 'Неверный логин или пароль.' }, 401);
    const loginAt = nowIso();
    await env.DB.prepare('UPDATE users SET last_login_at=? WHERE id=?').bind(loginAt, row.id).run();
    const session = await loginSession(env, row.id);
    return json({ token: session.token, expiresAt: session.expiresAt, user: { id: row.id, username: row.username, role: row.role } });
  }
  if (method === 'POST' && path === '/api/auth/logout') {
    const header = request.headers.get('Authorization') || '';
    if (header.startsWith('Bearer ')) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256(header.slice(7).trim())).run();
    return json({ ok: true });
  }
  if (method === 'POST' && path === '/api/leads') {
    const key = await rateKey(request, 'lead');
    if (!await rateAllowed(env, key, 8, 600)) return json({ error: 'Слишком частые заявки с этого подключения. Попробуйте позднее.' }, 429);
    const body = await readBody(request);
    if (text(body.website, 200)) return json({ ok: true, id: 'GZ-RECEIVED' }, 201);
    if (body.consent !== true) return json({ error: 'Необходимо подтвердить согласие на обработку контактных данных.' }, 400);
    const lead = await addLead(env, body);
    return json({ ok: true, lead }, 201);
  }

  const user = await auth(request, env);
  if (!user) return json({ error: 'Сеанс истёк. Войдите в CRM повторно.' }, 401);

  if (method === 'GET' && path === '/api/me') return json({ user });
  if (method === 'GET' && path === '/api/leads') {
    const result = await env.DB.prepare(`SELECT l.*, cu.username AS createdByName, uu.username AS updatedByName
      FROM leads l LEFT JOIN users cu ON cu.id=l.created_by LEFT JOIN users uu ON uu.id=l.updated_by
      ORDER BY l.created_at DESC`).all();
    return json({ leads: (result.results || []).map(leadFromRow) });
  }
  if (method === 'GET' && path === '/api/users') {
    const denied = userError(user); if (denied) return denied;
    const result = await env.DB.prepare('SELECT id,username,role,is_active,created_at,last_login_at FROM users ORDER BY id').all();
    return json({ users: result.results || [] });
  }
  if (method === 'GET' && path === '/api/events') {
    const rawSince = url.searchParams.get('since');
    if (rawSince === 'latest' || rawSince === null) {
      const latest = await env.DB.prepare('SELECT COALESCE(MAX(id),0) AS id FROM events').first();
      return json({ events: [], latestId: Number(latest?.id || 0) });
    }
    const since = Math.max(0, Number.parseInt(rawSince, 10) || 0);
    const result = await env.DB.prepare('SELECT id,type,lead_id AS leadId,created_at AS at FROM events WHERE id>? ORDER BY id LIMIT 200').bind(since).all();
    return json({ events: result.results || [], latestId: Number(result.results?.at(-1)?.id || since) });
  }
  if (method === 'POST' && path === '/api/leads/demo') {
    const lead = await addLead(env, { name: 'Тестовый клиент', phone: '+7 900 000-00-00', service: 'Тестовая заявка', details: 'Демонстрационная запись для проверки CRM и синхронизации.', consent: true, source: 'Тест CRM', demo: true }, user.id, true);
    return json({ lead }, 201);
  }
  if (method === 'POST' && path === '/api/leads/import') {
    const denied = userError(user); if (denied) return denied;
    const body = await readBody(request);
    if (!Array.isArray(body.leads) || body.leads.length > 5000) return json({ error: 'Ожидается массив не более чем из 5000 заявок.' }, 400);
    let imported = 0;
    const statements = [];
    for (const item of body.leads) {
      if (!item || typeof item !== 'object' || !item.id || !item.name || !item.phone) continue;
      try {
        const id = text(item.id, 48, true);
        if (!/^[A-Za-z0-9_-]{3,48}$/.test(id)) continue;
        const status = STATUSES.has(item.status) ? item.status : 'Новая';
        const created = text(item.createdAt, 40) || nowIso();
        const updated = text(item.updatedAt, 40) || created;
        statements.push(env.DB.prepare(`INSERT INTO leads(id,name,phone,service,date,details,status,note,consent,source,demo,created_at,updated_at,created_by,updated_by)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,phone=excluded.phone,service=excluded.service,
          date=excluded.date,details=excluded.details,status=excluded.status,note=excluded.note,consent=excluded.consent,source=excluded.source,
          updated_at=excluded.updated_at`).bind(id, text(item.name,100,true), text(item.phone,40,true), text(item.service,160), text(item.date,10),
          text(item.details,3000), status, text(item.note,500), item.consent ? 1 : 0, text(item.source,120) || 'Импорт', item.demo ? 1 : 0,
          created, updated, user.id, user.id));
        imported++;
      } catch { /* skip malformed imported row */ }
    }
    if (statements.length) {
      // D1 batch is one SQLite transaction. Chunk to stay within statement limits.
      for (let i = 0; i < statements.length; i += 50) await env.DB.batch(statements.slice(i, i + 50));
      await insertEvent(env, 'leads_imported', null);
    }
    return json({ imported });
  }
  if (method === 'POST' && path === '/api/users') {
    const denied = userError(user); if (denied) return denied;
    const body = await readBody(request);
    const username = text(body.username, 32, true).toLowerCase();
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) return json({ error: 'Логин: 3–32 символа, латиница, цифры, точка, дефис или подчёркивание.' }, 400);
    const salt = text(body.passwordSalt, 32, true).toLowerCase();
    const digest = text(body.passwordVerifier, 64, true).toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{64}$/.test(digest)) return json({ error: 'Не удалось подготовить безопасные данные пароля. Повторите создание аккаунта.' }, 400);
    const result = await env.DB.prepare(`INSERT INTO users(username,password_salt,password_hash,role,is_active,created_at)
      VALUES(?,?,?,'manager',1,?) RETURNING id,username,role,is_active`).bind(username, salt, digest, nowIso()).first();
    await insertEvent(env, 'users_changed');
    return json({ user: result }, 201);
  }
  const leadMatch = path.match(/^\/api\/leads\/([A-Za-z0-9_-]{3,48})$/);
  if (method === 'PATCH' && leadMatch) {
    const body = await readBody(request);
    const id = leadMatch[1];
    const sets = [];
    const values = [];
    if (Object.hasOwn(body, 'status')) {
      const status = text(body.status, 40, true);
      if (!STATUSES.has(status)) return json({ error: 'Недопустимый статус заявки.' }, 400);
      sets.push('status=?'); values.push(status);
    }
    if (Object.hasOwn(body, 'note')) { sets.push('note=?'); values.push(text(body.note, 500)); }
    if (!sets.length) return json({ error: 'Нет полей для обновления.' }, 400);
    const current = await env.DB.prepare('SELECT updated_at FROM leads WHERE id=?').bind(id).first();
    if (!current) return json({ error: 'Заявка не найдена.' }, 404);
    const expected = text(body.expectedUpdatedAt, 40);
    if (expected && expected !== current.updated_at) return json({ error: 'Заявку уже изменил другой сотрудник. Список обновлён — проверьте актуальные данные.', latest: await getLead(env, id) }, 409);
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString();
    sets.push('updated_at=?', 'updated_by=?'); values.push(updatedAt, user.id, id, current.updated_at);
    const changed = await env.DB.prepare(`UPDATE leads SET ${sets.join(',')} WHERE id=? AND updated_at=? RETURNING id`).bind(...values).first();
    if (!changed) return json({ error: 'Заявку одновременно изменил другой сотрудник. Обновите список и повторите действие.', latest: await getLead(env, id) }, 409);
    await insertEvent(env, 'lead_updated', id);
    return json({ lead: await getLead(env, id) });
  }
  const userMatch = path.match(/^\/api\/users\/(\d+)$/);
  if (method === 'PATCH' && userMatch) {
    const denied = userError(user); if (denied) return denied;
    const body = await readBody(request);
    if (typeof body.active !== 'boolean') return json({ error: 'Ожидается поле active: true или false.' }, 400);
    const targetId = Number(userMatch[1]);
    if (targetId === user.id && !body.active) return json({ error: 'Нельзя отключить собственную учётную запись.' }, 400);
    const result = await env.DB.prepare('UPDATE users SET is_active=? WHERE id=? RETURNING id').bind(body.active ? 1 : 0, targetId).first();
    if (!result) return json({ error: 'Пользователь не найден.' }, 404);
    if (!body.active) await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(targetId).run();
    await insertEvent(env, 'users_changed');
    const updated = await env.DB.prepare('SELECT id,username,role,is_active,created_at,last_login_at FROM users WHERE id=?').bind(targetId).first();
    return json({ user: updated });
  }
  if (method === 'DELETE' && leadMatch) {
    const denied = userError(user); if (denied) return denied;
    const result = await env.DB.prepare('DELETE FROM leads WHERE id=? RETURNING id').bind(leadMatch[1]).first();
    if (!result) return json({ error: 'Заявка не найдена.' }, 404);
    await insertEvent(env, 'lead_deleted', leadMatch[1]);
    return json({ ok: true });
  }
  return json({ error: 'API-маршрут не найден.' }, 404);
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (!cors.ok) return json({ error: 'Origin не разрешён. Проверьте ALLOWED_ORIGINS.' }, 403, cors.headers);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors.headers });
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return json({ error: 'Cloudflare Worker обслуживает только API.' }, 404, cors.headers);
    try {
      const response = await handleApi(request, env, url);
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(cors.headers)) headers.set(key, value);
      return new Response(response.body, { status: response.status, headers });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Внутренняя ошибка API.';
      const status = /UNIQUE constraint failed/.test(message) ? 409 : /Заполните|Слишком длинное|формате|JSON|Размер запроса|идентификатор/i.test(message) ? 400 : 500;
      return json({ error: status === 500 ? 'Внутренняя ошибка API. Проверьте журналы Cloudflare Worker.' : message }, status, cors.headers);
    }
  }
};
