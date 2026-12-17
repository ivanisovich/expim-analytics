// Чтение файлов проекта (схема, SQL-запросы, тестовые данные).
// В браузерной сборке этот модуль подменяется на web/resources.js — содержимое вшито в бандл.
import { readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);

/** @param {string} rel путь от корня проекта, например 'src/sql/pnl.sql' */
export const readResource = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');
