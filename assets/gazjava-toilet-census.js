(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const config = window.GAZJAVA_CONFIG || {};
  const BUCKET = 'toilet-census-photos';
  const NICK_KEY = 'gazjava_toilet_census_nickname_v1';
  const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
  const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

  let client;
  let session;
  let map;
  let selectedMarker;
  let selectedLocation = null;
  let markersLayer;
  let reports = [];
  let realtimeChannel;

  function setMessage(message, isError = false) {
    const el = $('formMessage');
    el.textContent = message;
    el.classList.toggle('error', isError);
    el.style.display = 'block';
  }

  function setLocationStatus(message, isError = false) {
    const el = $('locationStatus');
    el.textContent = message;
    el.classList.toggle('error', isError);
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('ru-RU', { day: '2-digit', month: 'long', year: 'numeric' });
  }

  function accessLabel(value) {
    return ({ public: 'Открыт посетителям', by_agreement: 'По договорённости', private: 'Частный объект' })[value] || 'Доступ не указан';
  }

  function publicPhotoUrl(path) {
    return client.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }

  function makePopup(row) {
    const root = document.createElement('div');
    if (row.photo_path) {
      const image = document.createElement('img');
      image.className = 'popup-photo';
      image.src = publicPhotoUrl(row.photo_path);
      image.alt = 'Фотография публикации';
      image.loading = 'lazy';
      root.append(image);
    }
    const title = document.createElement('p');
    title.className = 'popup-title';
    title.textContent = row.nickname || 'Участник переписи';
    const description = document.createElement('p');
    description.className = 'popup-description';
    description.textContent = row.description || '';
    const meta = document.createElement('div');
    meta.className = 'popup-meta';
    meta.textContent = `${accessLabel(row.access_type)} · ${formatDate(row.created_at)}`;
    root.append(title, description, meta);
    return root;
  }

  function makeMarker(row) {
    const icon = L.divIcon({
      className: 'toilet-marker',
      html: '<span aria-hidden="true">🚽</span>',
      iconSize: [35, 35],
      iconAnchor: [17, 17]
    });
    return L.marker([Number(row.latitude), Number(row.longitude)], { icon }).bindPopup(makePopup(row));
  }

  function makeReportCard(row) {
    const article = document.createElement('article');
    article.className = 'report-card';
    const image = document.createElement('img');
    image.className = 'report-image';
    image.src = publicPhotoUrl(row.photo_path);
    image.alt = `Фотография объекта от ${row.nickname || 'участника переписи'}`;
    image.loading = 'lazy';
    const body = document.createElement('div');
    body.className = 'report-body';
    const top = document.createElement('div');
    top.className = 'report-top';
    const name = document.createElement('h3');
    name.className = 'report-name';
    name.textContent = row.nickname || 'Участник переписи';
    const tag = document.createElement('span');
    tag.className = 'access-tag';
    tag.textContent = accessLabel(row.access_type);
    top.append(name, tag);
    const description = document.createElement('p');
    description.className = 'report-description';
    description.textContent = row.description || '';
    const date = document.createElement('div');
    date.className = 'report-date';
    date.textContent = formatDate(row.created_at);
    body.append(top, description, date);
    article.append(image, body);
    article.addEventListener('click', () => {
      map.setView([Number(row.latitude), Number(row.longitude)], Math.max(map.getZoom(), 14), { animate: true });
      const marker = markersLayer.getLayers().find(item => item.options.reportId === row.id);
      if (marker) marker.openPopup();
      $('toiletMap').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    article.style.cursor = 'pointer';
    return article;
  }

  function renderReports(rows) {
    reports = rows || [];
    markersLayer.clearLayers();
    const list = $('reportsList');
    list.replaceChildren();
    $('reportCount').textContent = `${reports.length} ${reports.length === 1 ? 'публикация' : 'публикаций'}`;
    $('listCount').textContent = String(reports.length);
    if (!reports.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Пока нет публикаций. Стань первым участником переписи!';
      list.append(empty);
      return;
    }
    reports.forEach(row => {
      const marker = makeMarker(row);
      marker.options.reportId = row.id;
      marker.addTo(markersLayer);
      list.append(makeReportCard(row));
    });
  }

  async function loadReports() {
    const { data, error } = await client
      .from('toilet_census_reports')
      .select('id,nickname,description,latitude,longitude,access_type,photo_path,created_at')
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;
    renderReports(data || []);
  }

  function chooseLocation(latitude, longitude, zoom = 15) {
    const lat = Number(latitude);
    const lon = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      setLocationStatus('Не удалось определить корректные координаты.', true);
      return;
    }
    selectedLocation = { latitude: lat, longitude: lon };
    if (selectedMarker) selectedMarker.remove();
    const selectedIcon = L.divIcon({ className: 'toilet-marker', html: '<span aria-hidden="true">📍</span>', iconSize: [35, 35], iconAnchor: [17, 17] });
    selectedMarker = L.marker([lat, lon], { icon: selectedIcon, draggable: true }).addTo(map);
    selectedMarker.on('dragend', event => {
      const point = event.target.getLatLng();
      selectedLocation = { latitude: point.lat, longitude: point.lng };
      setLocationStatus(`Место выбрано: ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}. Перетащи метку, чтобы уточнить точку.`);
    });
    map.setView([lat, lon], Math.max(map.getZoom(), zoom), { animate: true });
    setLocationStatus(`Место выбрано: ${lat.toFixed(5)}, ${lon.toFixed(5)}. Перетащи метку, чтобы уточнить точку.`);
  }

  function initMap() {
    if (!window.L) throw new Error('Не загрузилась библиотека карты Leaflet. Проверь подключение к интернету и обнови страницу.');
    map = L.map('toiletMap', { scrollWheelZoom: true }).setView([25, 10], 2);
    // Убираем стандартную подпись/брендинг Leaflet; атрибуция OpenStreetMap остаётся на карте.
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'
    }).addTo(map);
    markersLayer = L.featureGroup().addTo(map);
    map.on('click', event => chooseLocation(event.latlng.lat, event.latlng.lng));
    setTimeout(() => map.invalidateSize(), 150);
  }

  async function ensureGuestSession() {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    session = data?.session;
    if (!session) {
      const result = await client.auth.signInAnonymously();
      if (result.error) throw result.error;
      session = result.data?.session;
    }
    if (!session?.user?.id) throw new Error('Не удалось создать гостевую сессию. Проверь, включены ли Anonymous Sign-Ins в настройках Supabase Auth.');
  }

  function getExtension(file) {
    if (file.type === 'image/jpeg') return 'jpg';
    if (file.type === 'image/png') return 'png';
    if (file.type === 'image/webp') return 'webp';
    return '';
  }

  async function publishReport(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('publishBtn');
    if ($('websiteTrap').value.trim()) return;
    if (!selectedLocation) {
      setMessage('Сначала выбери точку на карте или нажми «Определить моё местоположение».', true);
      return;
    }
    const nickname = $('toiletNickname').value.trim();
    const description = $('toiletDescription').value.trim();
    const accessType = $('toiletAccess').value;
    const file = $('toiletPhoto').files?.[0];
    if (nickname.length < 2 || nickname.length > 32) return setMessage('Имя должно содержать от 2 до 32 символов.', true);
    if (description.length < 5 || description.length > 700) return setMessage('Описание должно содержать от 5 до 700 символов.', true);
    if (!file || !ALLOWED_TYPES.has(file.type)) return setMessage('Выбери фотографию в формате JPG, PNG или WebP.', true);
    if (file.size > MAX_PHOTO_BYTES) return setMessage('Фотография слишком большая. Максимальный размер — 8 МБ.', true);
    if (!$('toiletConsent').checked) return setMessage('Подтверди, что понимаешь условия публичной публикации.', true);
    if (!session?.user?.id) return setMessage('Гостевая сессия не найдена. Перезагрузи страницу.', true);

    button.disabled = true;
    button.textContent = 'Публикуем…';
    $('formMessage').style.display = 'none';
    const extension = getExtension(file);
    const path = `${session.user.id}/${crypto.randomUUID()}.${extension}`;
    let uploaded = false;
    try {
      const { error: uploadError } = await client.storage.from(BUCKET).upload(path, file, {
        cacheControl: '3600',
        contentType: file.type,
        upsert: false
      });
      if (uploadError) throw uploadError;
      uploaded = true;
      const { data, error } = await client.from('toilet_census_reports').insert({
        user_id: session.user.id,
        nickname,
        description,
        access_type: accessType,
        latitude: selectedLocation.latitude,
        longitude: selectedLocation.longitude,
        photo_path: path
      }).select('id').single();
      if (error) throw error;
      localStorage.setItem(NICK_KEY, nickname);
      form.reset();
      $('toiletNickname').value = nickname;
      selectedLocation = null;
      if (selectedMarker) selectedMarker.remove();
      selectedMarker = null;
      setLocationStatus('Публикация добавлена. Выбери новую точку, чтобы отправить ещё одну.');
      setMessage(`Готово! Публикация${data?.id ? ` ${data.id.slice(0, 8)}` : ''} появилась на общей карте.`);
      await loadReports();
    } catch (error) {
      if (uploaded) {
        try { await client.storage.from(BUCKET).remove([path]); } catch (_) { /* Keep the original error for the user. */ }
      }
      const detail = error?.message || 'Неизвестная ошибка Supabase.';
      setMessage(`${detail} Проверь настройки Supabase и выполненную миграцию переписи унитазов.`, true);
    } finally {
      button.disabled = false;
      button.textContent = 'Опубликовать на карте 🚽';
    }
  }

  async function init() {
    if (!config.SUPABASE_URL || config.SUPABASE_URL.includes('YOUR_PROJECT_REF') || !config.SUPABASE_PUBLISHABLE_KEY || config.SUPABASE_PUBLISHABLE_KEY.includes('REPLACE_ME')) {
      throw new Error('Сначала укажи URL и публичный ключ Supabase в assets/config.js. Карту OpenStreetMap можно открыть, но публикации требуют подключения базы.');
    }
    if (!window.supabase?.createClient) throw new Error('Не загрузилась библиотека Supabase JS. Обнови страницу или проверь подключение к CDN.');
    client = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    await ensureGuestSession();
    const savedNickname = localStorage.getItem(NICK_KEY) || '';
    $('toiletNickname').value = savedNickname;
    await loadReports();
    realtimeChannel = client.channel('gazjava-toilet-census-live')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'toilet_census_reports' }, () => {
        loadReports().catch(error => setMessage(error?.message || 'Не удалось обновить карту.', true));
      })
      .subscribe();
  }

  try {
    initMap();
    $('toiletForm').addEventListener('submit', publishReport);
    $('locateBtn').addEventListener('click', () => {
      if (!navigator.geolocation) {
        setLocationStatus('Браузер не поддерживает определение местоположения. Нажми на карту вручную.', true);
        return;
      }
      $('locateBtn').disabled = true;
      $('locateBtn').textContent = 'Определяем…';
      navigator.geolocation.getCurrentPosition(
        position => {
          chooseLocation(position.coords.latitude, position.coords.longitude, 16);
          $('locateBtn').disabled = false;
          $('locateBtn').textContent = '◎ Определить моё местоположение';
        },
        error => {
          const detail = error.code === 1 ? 'Доступ к геолокации не разрешён.' : 'Не удалось определить местоположение.';
          setLocationStatus(`${detail} Можно выбрать точку вручную на карте.`, true);
          $('locateBtn').disabled = false;
          $('locateBtn').textContent = '◎ Определить моё местоположение';
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
      );
    });
    init().catch(error => {
      $('reportCount').textContent = 'База не подключена';
      $('reportsList').innerHTML = '';
      const message = document.createElement('div');
      message.className = 'empty';
      message.textContent = error?.message || 'Не удалось подключиться к Supabase.';
      $('reportsList').append(message);
      setMessage(error?.message || 'Не удалось подключиться к Supabase.', true);
    });
  } catch (error) {
    setMessage(error?.message || 'Не удалось загрузить карту.', true);
  }
})();
