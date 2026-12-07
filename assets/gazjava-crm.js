/*
 * ООО «Газява» — локальное хранилище псевдо-CRM.
 * Важно: IndexedDB хранится только в текущем браузере/профиле и на текущем origin.
 * Это прототип для тестирования, не серверная база и не средство защищённого хранения.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'gazjava_pseudo_crm';
  const DB_VERSION = 1;
  let dbPromise;

  function openDB() {
    if (!('indexedDB' in global)) {
      return Promise.reject(new Error('Этот браузер не поддерживает локальную базу IndexedDB.'));
    }
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('leads')) {
          const store = db.createObjectStore('leads', { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
          store.createIndex('status', 'status', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Не удалось открыть локальную базу.'));
      request.onblocked = () => reject(new Error('База заблокирована другой вкладкой. Закройте другие вкладки сайта и повторите попытку.'));
    });
    return dbPromise;
  }

  async function transaction(storeName, mode, action) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      try {
        result = action(store);
      } catch (error) {
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve(result && 'result' in result ? result.result : result);
      tx.onerror = () => reject(tx.error || new Error('Ошибка операции с базой.'));
      tx.onabort = () => reject(tx.error || new Error('Операция с базой отменена.'));
    });
  }

  async function saveLead(lead) {
    const record = {
      ...lead,
      id: String(lead.id || makeId()),
      status: lead.status || 'Новая',
      note: lead.note || '',
      createdAt: lead.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await transaction('leads', 'readwrite', store => store.put(record));
    return record;
  }

  async function getLeads() {
    const result = await transaction('leads', 'readonly', store => store.getAll());
    return (result || []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async function updateLead(id, changes) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readwrite');
      const store = tx.objectStore('leads');
      const get = store.get(id);
      let updated;
      get.onsuccess = () => {
        if (!get.result) {
          reject(new Error('Заявка не найдена. Возможно, она уже удалена.'));
          tx.abort();
          return;
        }
        updated = { ...get.result, ...changes, id, updatedAt: new Date().toISOString() };
        store.put(updated);
      };
      get.onerror = () => reject(get.error || new Error('Не удалось прочитать заявку.'));
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => reject(tx.error || new Error('Не удалось обновить заявку.'));
      tx.onabort = () => { if (!updated) reject(tx.error || new Error('Операция отменена.')); };
    });
  }

  async function deleteLead(id) {
    await transaction('leads', 'readwrite', store => store.delete(id));
  }

  async function importLeads(records) {
    if (!Array.isArray(records)) throw new Error('Файл должен содержать массив заявок JSON.');
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readwrite');
      const store = tx.objectStore('leads');
      let imported = 0;
      records.forEach(item => {
        if (!item || typeof item !== 'object' || !item.id || !item.name || !item.phone) return;
        store.put({
          ...item,
          id: String(item.id),
          status: item.status || 'Новая',
          note: item.note || '',
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
        imported += 1;
      });
      tx.oncomplete = () => resolve(imported);
      tx.onerror = () => reject(tx.error || new Error('Не удалось импортировать резервную копию.'));
    });
  }

  function makeId() {
    const date = new Date();
    const stamp = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('');
    const suffix = global.crypto && crypto.getRandomValues
      ? Array.from(crypto.getRandomValues(new Uint32Array(1)))[0].toString(36).slice(0, 5).toUpperCase()
      : Math.random().toString(36).slice(2, 7).toUpperCase();
    return `GZ-${stamp}-${suffix}`;
  }

  global.GazJavaCRM = {
    saveLead,
    getLeads,
    updateLead,
    deleteLead,
    importLeads,
    makeId,
    databaseName: DB_NAME
  };
})(window);
