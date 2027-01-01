// Хранилище: IndexedDB. Всё лежит только на устройстве.
const DB_NAME = 'krug-db';
const DB_VERSION = 1;

export const STORES = {
  chats: { keyPath: 'id', indexes: [['updatedAt', 'updatedAt']] },
  messages: {
    keyPath: 'id',
    indexes: [
      ['chatId', 'chatId'],
      ['chat_created', ['chatId', 'createdAt']],
    ],
  },
  folders: { keyPath: 'id' },
  blocks: { keyPath: 'id' },
  notebooks: { keyPath: 'id' },
  notes: { keyPath: 'id', indexes: [['notebookId', 'notebookId']] },
  keys: { keyPath: 'id' },
  chains: { keyPath: 'id' },
  settings: { keyPath: 'id' },
  images: { keyPath: 'id' },
};

let _db = null;

export function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, def] of Object.entries(STORES)) {
        if (db.objectStoreNames.contains(name)) continue;
        const st = db.createObjectStore(name, { keyPath: def.keyPath });
        for (const [iname, ipath] of def.indexes || []) st.createIndex(iname, ipath);
      }
    };
    req.onsuccess = () => {
      _db = req.result;
      _db.onversionchange = () => _db.close();
      res(_db);
    };
    req.onerror = () => rej(req.error);
  });
}

function run(store, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((res, rej) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        let out;
        try {
          const r = fn(s);
          if (r) r.onsuccess = () => (out = r.result);
        } catch (e) {
          rej(e);
          return;
        }
        t.oncomplete = () => res(out);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error || new Error('abort'));
      })
  );
}

export const put = (store, val) => run(store, 'readwrite', (s) => s.put(val));
export const get = (store, id) => run(store, 'readonly', (s) => s.get(id));
export const del = (store, id) => run(store, 'readwrite', (s) => s.delete(id));
export const getAll = (store) => run(store, 'readonly', (s) => s.getAll());
export const clearStore = (store) => run(store, 'readwrite', (s) => s.clear());

export function byIndex(store, index, value) {
  return run(store, 'readonly', (s) => s.index(index).getAll(value));
}

export async function delMany(store, ids) {
  if (!ids.length) return;
  const db = await openDB();
  await new Promise((res, rej) => {
    const t = db.transaction(store, 'readwrite');
    const s = t.objectStore(store);
    ids.forEach((id) => s.delete(id));
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}

// --- Экспорт / импорт всей истории ---
export async function exportAll() {
  const dump = { app: 'krug', version: DB_VERSION, exportedAt: Date.now(), data: {} };
  for (const store of Object.keys(STORES)) {
    const rows = await getAll(store);
    if (store === 'images') {
      dump.data.images = [];
      for (const img of rows) {
        const { blob, ...rest } = img;
        const dataUrl = await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = () => rej(r.error);
          r.readAsDataURL(blob);
        });
        dump.data.images.push({ ...rest, dataUrl });
      }
    } else {
      dump.data[store] = rows;
    }
  }
  return dump;
}

export async function importAll(dump, { replace = true } = {}) {
  if (!dump || dump.app !== 'krug' || !dump.data) throw new Error('Это не файл резервной копии SamsaraRPG.');
  if (replace) {
    for (const store of Object.keys(STORES)) await clearStore(store);
  }
  for (const [store, rows] of Object.entries(dump.data)) {
    if (!STORES[store]) continue;
    if (store === 'images') {
      const { dataURLToBlob } = await import('./util.js');
      for (const row of rows) {
        const { dataUrl, ...rest } = row;
        await put('images', { ...rest, blob: dataURLToBlob(dataUrl) });
      }
    } else {
      for (const row of rows) await put(store, row);
    }
  }
}

export async function storageInfo() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  const est = await navigator.storage.estimate();
  return est;
}
