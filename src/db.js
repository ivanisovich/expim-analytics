import { DatabaseSync } from 'node:sqlite';
import { readResource } from './resources.js';

const SCHEMA = readResource('src/schema.sql');

/** Открывает (или создаёт) базу и применяет схему. ':memory:' — для тестов. */
export function openDb(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec(SCHEMA);
  return db;
}

const depth = new WeakMap();

/** Транзакция; вложенные вызовы выполняются внутри внешней. */
export function tx(db, fn) {
  const d = depth.get(db) ?? 0;
  if (d > 0) {
    depth.set(db, d + 1);
    try {
      return fn();
    } finally {
      depth.set(db, d);
    }
  }
  db.exec('BEGIN IMMEDIATE');
  depth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    depth.set(db, 0);
  }
}
