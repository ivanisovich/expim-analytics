// Отчётность целиком: SQLite + SQL-запросы из src/sql + FIFO на тестовых данных задания.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { resetDemo } from '../src/seed.js';
import { dashboard, ledger } from '../src/reports.js';
import { addReceipt, addReturn, addSale } from '../src/service.js';

function demoDb() {
  const db = openDb(':memory:');
  resetDemo(db);
  return db;
}
const DEC = { from: '2026-12-01', to: '2026-12-31' };
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
const MAIN = ['revenue', 'cogs', 'expenses', 'profit'];

test('Сводка по тестовым данным совпадает с ручным расчётом', () => {
  const d = dashboard(demoDb(), DEC);

  assert.deepEqual(pick(d.totals, [...MAIN, 'commission', 'logistics', 'advertising']), {
    revenue: 6900,
    cogs: 4000, // 1800 + 1000 + 1200
    expenses: 1290,
    profit: 1610,
    commission: 690,
    logistics: 270,
    advertising: 330,
  });
  assert.equal(d.totals.margin.toFixed(2), '23.33');

  const byName = Object.fromEntries(d.byProduct.map((p) => [p.name, pick(p, [...MAIN, 'stock_qty', 'stock_value'])]));
  assert.deepEqual(byName, {
    'Товар А': { revenue: 4500, cogs: 2800, expenses: 850, profit: 850, stock_qty: 1, stock_value: 1000 },
    'Товар Б': { revenue: 2400, cogs: 1200, expenses: 440, profit: 760, stock_qty: 3, stock_value: 1800 },
  });

  const byMp = Object.fromEntries(d.byMarketplace.map((m) => [m.marketplace, pick(m, MAIN)]));
  assert.deepEqual(byMp, {
    ozon: { revenue: 5400, cogs: 3000, expenses: 990, profit: 1410 },
    wb: { revenue: 1500, cogs: 1000, expenses: 300, profit: 200 },
  });

  assert.equal(d.stock.value, 2800);
  assert.equal(d.stock.qty, 4);
  assert.deepEqual(d.warnings, []);
});

test('Детализация показателя складывается ровно в показатель', () => {
  const db = demoDb();
  const d = dashboard(db, DEC);
  const cogsA = ledger(db, { ...DEC, metric: 'cogs', product_id: d.byProduct[0].product_id });

  // Себестоимость товара А = 3 списания партий: 800 + 1000 (продажа Ozon) + 1000 (продажа WB)
  assert.deepEqual(
    cogsA.entries.map((e) => [e.sale_date, e.lot_date, e.qty, e.unit_amount]),
    [
      ['2026-12-05', '2026-12-01', 1, 800],
      ['2026-12-05', '2026-12-03', 1, 1000],
      ['2026-12-06', '2026-12-03', 1, 1000],
    ],
  );
  assert.equal(-cogsA.total, d.byProduct[0].cogs);
  assert.equal(ledger(db, { ...DEC, metric: 'profit' }).total, d.totals.profit);
});

test('Фильтр по периоду: показатели за 05–06.12, остатки — на конец периода', () => {
  const d = dashboard(demoDb(), { from: '2026-12-05', to: '2026-12-06' });

  assert.deepEqual(pick(d.totals, MAIN), { revenue: 4500, cogs: 2800, expenses: 850, profit: 850 });
  // На 06.12 товар Б ещё не продавался: 5 × 600 = 3000, плюс 1 × 1000 по товару А
  assert.equal(d.stock.value, 4000);
});

test('Новые операции сразу пересчитывают показатели, включая ввод задним числом', () => {
  const db = demoDb();

  addReceipt(db, { date: '2026-12-02', product_id: 1, qty: 1, unit_cost: 900 }); // товар А, задним числом
  let d = dashboard(db, DEC);
  assert.deepEqual(pick(d.totals, MAIN), { revenue: 6900, cogs: 3900, expenses: 1290, profit: 1710 });
  assert.equal(d.stock.value, 3800); // А: 2 × 1000, Б: 3 × 600

  addSale(db, { date: '2026-12-08', marketplace: 'wb', product_id: 2, qty: 1, unit_price: 1100, commission: 100, logistics: 50 });
  d = dashboard(db, DEC);
  assert.deepEqual(pick(d.totals, MAIN), { revenue: 8000, cogs: 4500, expenses: 1440, profit: 2060 });
  assert.equal(d.stock.value, 3200);

  // Возврат 1 шт. из продажи WB 08.12: выручка −1100, себестоимость −600, товар снова на складе
  const saleId = db.prepare("SELECT id FROM sale WHERE sale_date = '2026-12-08'").get().id;
  addReturn(db, { sale_id: saleId, date: '2026-12-10', qty: 1 });
  d = dashboard(db, DEC);
  assert.deepEqual(pick(d.totals, MAIN), { revenue: 6900, cogs: 3900, expenses: 1440, profit: 1560 });
  assert.equal(d.stock.value, 3800);
});

test('Некорректный ввод отклоняется и не меняет данные', () => {
  const db = demoDb();
  assert.throws(() => addSale(db, { date: '2026-12-40', marketplace: 'ozon', product_id: 1, qty: 1, unit_price: 100 }), /дату/);
  assert.throws(() => addSale(db, { date: '2026-12-08', marketplace: 'ozon', product_id: 1, qty: 0, unit_price: 100 }), /Количество/);
  assert.throws(() => addReceipt(db, { date: '2026-12-08', product_id: 1, qty: 1, unit_cost: -5 }), /Цена закупки/);
  assert.equal(dashboard(db, DEC).totals.revenue, 6900);
});
