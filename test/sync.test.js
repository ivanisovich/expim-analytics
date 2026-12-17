// Интеграции: повторная загрузка, изменения задним числом, сопоставление ID площадок.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadMock, resetDemo } from '../src/seed.js';
import { syncMarketplace } from '../src/integrations/sync.js';
import { dashboard } from '../src/reports.js';

const DEC = { from: '2026-12-01', to: '2026-12-31' };
function demoDb() {
  const db = openDb(':memory:');
  resetDemo(db);
  return db;
}
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test('Повторная загрузка тех же операций не создаёт дублей', () => {
  const db = demoDb();
  const before = { sales: count(db, 'sale'), expenses: count(db, 'expense') };

  const ozon = syncMarketplace(db, 'ozon', loadMock('ozon'));
  const wb = syncMarketplace(db, 'wb', loadMock('wb'));

  assert.deepEqual([ozon.inserted, ozon.updated, wb.inserted, wb.updated], [0, 0, 0, 0]);
  assert.equal(ozon.unchanged + wb.unchanged, before.sales + before.expenses);
  assert.deepEqual({ sales: count(db, 'sale'), expenses: count(db, 'expense') }, before);
  assert.equal(dashboard(db, DEC).totals.profit, 1610);
});

test('Площадка изменила операцию задним числом — запись обновляется, отчёт пересчитывается', () => {
  const db = demoDb();
  const payload = loadMock('ozon');
  payload.finance_operations[0].sale_commission = -360; // комиссия Ozon по товару А: 300 → 360

  const result = syncMarketplace(db, 'ozon', payload);

  assert.equal(result.updated, 1);
  assert.equal(result.inserted, 0);
  const d = dashboard(db, DEC);
  assert.equal(d.totals.commission, 750);
  assert.equal(d.totals.profit, 1550);
});

test('Разные ID одного товара на Ozon и WB сводятся в одну карточку; неизвестный ID не теряется молча', () => {
  const db = demoDb();
  const a = dashboard(db, DEC).cells.filter((c) => c.product_id === 1);
  assert.deepEqual(
    a.map((c) => [c.marketplace, c.revenue]),
    [
      ['ozon', 3000], // Ozon sku 1000001
      ['wb', 1500], // WB nmID 2000001
    ],
  );

  const payload = loadMock('wb');
  payload.sales.push({ ...payload.sales[0], srid: 'new-srid', nmId: 9999999 });
  const result = syncMarketplace(db, 'wb', payload);
  assert.deepEqual(result.unmapped, ['nm_id=9999999']);
  const run = db.prepare('SELECT unmapped, message FROM sync_run ORDER BY id DESC LIMIT 1').get();
  assert.equal(run.unmapped, 1);
  assert.match(run.message, /9999999/);
});
