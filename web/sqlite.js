// Замена node:sqlite для браузера: тот же интерфейс DatabaseSync (prepare/all/get/run/exec)
// поверх sql.js — SQLite, скомпилированного в WebAssembly. Благодаря этому src/*.js
// и SQL-запросы работают в браузере без изменений.
//
// Имя базы вида 'browser:<ключ>' — база сохраняется в localStorage под этим ключом.

const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// node:sqlite принимает именованные параметры без префикса ({ from }), sql.js — с префиксом ({ ':from' })
function bindArgs(args) {
  if (args.length === 1 && args[0] !== null && typeof args[0] === 'object' && !Array.isArray(args[0])) {
    const out = {};
    for (const [key, value] of Object.entries(args[0])) out[/^[:$@]/.test(key) ? key : `:${key}`] = value;
    return out;
  }
  return args;
}

class Statement {
  constructor(raw, sql) {
    this.raw = raw;
    this.sql = sql;
  }
  #withStatement(args, fn) {
    const st = this.raw.prepare(this.sql);
    try {
      st.bind(bindArgs(args));
      return fn(st);
    } finally {
      st.free();
    }
  }
  all(...args) {
    return this.#withStatement(args, (st) => {
      const rows = [];
      while (st.step()) rows.push(st.getAsObject());
      return rows;
    });
  }
  get(...args) {
    return this.#withStatement(args, (st) => (st.step() ? st.getAsObject() : undefined));
  }
  run(...args) {
    this.#withStatement(args, (st) => st.step());
    const changes = this.raw.getRowsModified();
    const lastInsertRowid = this.raw.exec('SELECT last_insert_rowid()')[0].values[0][0];
    return { changes, lastInsertRowid };
  }
}

export class DatabaseSync {
  constructor(name = ':memory:') {
    const SQL = globalThis.__SQL;
    if (!SQL) throw new Error('sql.js ещё не загружен');
    this.storageKey = name.startsWith('browser:') ? name.slice('browser:'.length) : null;
    const saved = this.storageKey ? localStorage.getItem(this.storageKey) : null;
    this.raw = saved ? new SQL.Database(fromBase64(saved)) : new SQL.Database();
  }
  exec(sql) {
    this.raw.exec(sql);
  }
  prepare(sql) {
    return new Statement(this.raw, sql);
  }
  close() {
    this.raw.close();
  }
  /** Сохранить базу в localStorage (вызывается после каждого изменения данных). */
  persist() {
    if (!this.storageKey) return;
    localStorage.setItem(this.storageKey, toBase64(this.raw.export()));
    // export() переоткрывает базу в sql.js и сбрасывает PRAGMA — включаем внешние ключи обратно
    this.raw.exec('PRAGMA foreign_keys = ON');
  }
}
