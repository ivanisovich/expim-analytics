// FIFO-движок отдельно от БД: себестоимость, поступление задним числом, дефицит, возврат.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFifo } from '../src/fifo.js';

// Тестовые данные задания (деньги — в рублях, движку единицы не важны)
const receipts = [
  { id: 1, product_id: 'A', date: '2026-12-01', qty: 1, unit_cost: 800 },
  { id: 2, product_id: 'A', date: '2026-12-03', qty: 3, unit_cost: 1000 },
  { id: 3, product_id: 'B', date: '2026-12-04', qty: 5, unit_cost: 600 },
];
const sales = [
  { id: 1, product_id: 'A', date: '2026-12-05', qty: 2 }, // Ozon
  { id: 2, product_id: 'A', date: '2026-12-06', qty: 1 }, // WB
  { id: 3, product_id: 'B', date: '2026-12-07', qty: 2 }, // Ozon
];

const cogsBySale = ({ allocations }) => {
  const out = {};
  for (const a of allocations) out[a.sale_id] = (out[a.sale_id] ?? 0) + a.qty * (a.unit_cost ?? 0);
  return out;
};
const lotsLeft = ({ allocations }, lots) =>
  Object.fromEntries(
    lots.map((r) => [r.id, r.qty - allocations.filter((a) => a.receipt_id === r.id).reduce((s, a) => s + a.qty, 0)]),
  );

test('FIFO: продажа списывает сначала самую раннюю партию, затем следующую', () => {
  const result = computeFifo({ receipts, sales });

  // 05.12: 1 шт × 800 (партия 01.12) + 1 шт × 1000 (партия 03.12) = 1800
  assert.deepEqual(
    result.allocations.filter((a) => a.sale_id === 1).map((a) => [a.receipt_id, a.qty, a.unit_cost]),
    [
      [1, 1, 800],
      [2, 1, 1000],
    ],
  );
  assert.deepEqual(cogsBySale(result), { 1: 1800, 2: 1000, 3: 1200 });
  // Остатки: А — 1 шт по 1000 из партии 03.12, Б — 3 шт по 600
  assert.deepEqual(lotsLeft(result, receipts), { 1: 0, 2: 1, 3: 3 });
  assert.deepEqual(result.issues, []);
});

test('Поступление задним числом меняет себестоимость уже проведённых продаж', () => {
  const backdated = { id: 4, product_id: 'A', date: '2026-12-02', qty: 1, unit_cost: 900 };
  const result = computeFifo({ receipts: [...receipts, backdated], sales });

  // Продажа 05.12 теперь берёт 800 (01.12) + 900 (02.12), а не 800 + 1000
  assert.deepEqual(cogsBySale(result), { 1: 1700, 2: 1000, 3: 1200 });
  assert.deepEqual(lotsLeft(result, [...receipts, backdated]), { 1: 0, 2: 2, 3: 3, 4: 0 });
});

test('Продажа сверх остатка: недостающая часть — дефицит без выдуманной себестоимости', () => {
  const result = computeFifo({
    receipts,
    sales: [...sales, { id: 4, product_id: 'A', date: '2026-12-08', qty: 3 }],
  });

  const extra = result.allocations.filter((a) => a.sale_id === 4).map((a) => [a.receipt_id, a.qty, a.unit_cost]);
  assert.deepEqual(extra, [
    [2, 1, 1000], // последняя единица партии 03.12
    [null, 2, null], // 2 шт не покрыты поступлениями
  ]);
  assert.deepEqual(result.issues, [{ type: 'shortage', sale_id: 4, product_id: 'A', date: '2026-12-08', qty: 2 }]);
});

test('Поступление в тот же день, что и продажа, обрабатывается раньше продажи', () => {
  const result = computeFifo({
    receipts: [{ id: 1, product_id: 'C', date: '2026-12-10', qty: 1, unit_cost: 500 }],
    sales: [{ id: 1, product_id: 'C', date: '2026-12-10', qty: 1 }],
  });
  assert.deepEqual(cogsBySale(result), { 1: 500 });
  assert.deepEqual(result.issues, []);
});

test('Возврат покупателя возвращает единицу в ту же партию по исходной стоимости', () => {
  const result = computeFifo({
    receipts,
    sales,
    returns: [{ id: 1, sale_id: 1, date: '2026-12-09', qty: 1 }],
  });

  // Возвращается последняя списанная единица продажи 05.12 — из партии 03.12 по 1000
  assert.deepEqual(
    result.allocations.filter((a) => a.return_id === 1).map((a) => [a.receipt_id, a.qty, a.unit_cost, a.op_date]),
    [[2, -1, 1000, '2026-12-09']],
  );
  assert.deepEqual(cogsBySale(result), { 1: 800, 2: 1000, 3: 1200 });
  assert.deepEqual(lotsLeft(result, receipts), { 1: 0, 2: 2, 3: 3 });
});
