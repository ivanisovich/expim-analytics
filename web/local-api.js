// API в браузере: те же маршруты (src/api.js), что у HTTP-сервера, но вызовы идут
// напрямую в код, а SQLite (sql.js) работает в странице. Данные хранятся в localStorage.
import { openDb } from '../src/db.js';
import { resetDemo } from '../src/seed.js';
import { createApi } from '../src/api.js';

const DB_NAME = 'browser:expim-analytics-db-v1';

const ready = (async () => {
  globalThis.__SQL = await globalThis.initSqlJs({ locateFile: (file) => file });
  let db;
  try {
    db = openDb(DB_NAME);
  } catch {
    // Сохранённая база повреждена — начинаем с тестовых данных
    localStorage.removeItem(DB_NAME.slice('browser:'.length));
    db = openDb(DB_NAME);
  }
  if (db.prepare('SELECT COUNT(*) AS n FROM product').get().n === 0) {
    resetDemo(db);
    db.persist();
  }
  return { db, handle: createApi(db) };
})();

// Подключается к public/app.js: тот вызывает этот транспорт вместо fetch('/api/…')
globalThis.__apiTransport = async (method, path, params, body) => {
  const { db, handle } = await ready;
  const data = handle(method, `/api/${path}`, new URLSearchParams(params), body ?? {});
  if (method !== 'GET') db.persist();
  return JSON.parse(JSON.stringify(data)); // как ответ сервера: без общих ссылок на объекты
};
