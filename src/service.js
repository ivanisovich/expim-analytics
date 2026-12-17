// Команды: запись первичных операций + пересчёт FIFO в одной транзакции.
import { tx } from './db.js';
import { computeFifo } from './fifo.js';
import { ValidationError, isIsoDate, toKop } from './util.js';

/**
 * Полный пересчёт себестоимости по FIFO из первичных операций.
 * В прототипе пересчитывается всё (данных мало). В рабочей системе — только
 * затронутые товары и только начиная с самой ранней изменённой даты.
 */
export function recalculate(db) {
  const receipts = db.prepare('SELECT id, product_id, doc_date AS date, qty, unit_cost FROM receipt').all();
  const sales = db.prepare('SELECT id, product_id, sale_date AS date, qty FROM sale').all();
  const returns = db.prepare('SELECT id, sale_id, return_date AS date, qty FROM sale_return').all();
  const { allocations, issues } = computeFifo({ receipts, sales, returns });

  return tx(db, () => {
    db.exec('DELETE FROM cogs_allocation');
    const insert = db.prepare(
      `INSERT INTO cogs_allocation (sale_id, return_id, receipt_id, product_id, op_date, qty, unit_cost)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const a of allocations) {
      insert.run(a.sale_id, a.return_id, a.receipt_id, a.product_id, a.op_date, a.qty, a.unit_cost);
    }
    return { allocations: allocations.length, issues };
  });
}

// ── Валидация ввода ─────────────────────────────────────────────────────────
function date(value, label = 'Дата') {
  if (!isIsoDate(value)) throw new ValidationError(`${label}: укажите корректную дату`);
  return value;
}
function quantity(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new ValidationError('Количество — целое число больше нуля');
  return n;
}
function money(value, label, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return 0;
  const n = Number(value);
  if (value === '' || value === null || !Number.isFinite(n) || n < 0) {
    throw new ValidationError(`${label}: укажите сумму не меньше нуля`);
  }
  return toKop(n);
}
function existingProduct(db, id) {
  const row = db.prepare('SELECT id FROM product WHERE id = ?').get(Number(id) || 0);
  if (!row) throw new ValidationError('Выберите товар');
  return row.id;
}
function existingMarketplace(db, code) {
  const row = db.prepare('SELECT code FROM marketplace WHERE code = ?').get(String(code ?? ''));
  if (!row) throw new ValidationError('Выберите площадку');
  return row.code;
}

function shortageOf(db, saleId) {
  const row = db
    .prepare('SELECT COALESCE(SUM(qty), 0) AS qty FROM cogs_allocation WHERE sale_id = ? AND receipt_id IS NULL')
    .get(saleId);
  return row.qty;
}

// ── Команды ─────────────────────────────────────────────────────────────────
export function addReceipt(db, input) {
  return tx(db, () => {
    let productId;
    const newName = String(input.new_product_name ?? '').trim();
    if (newName) {
      const next = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS n FROM product').get().n;
      const res = db.prepare('INSERT INTO product (sku, name) VALUES (?, ?)').run(`P-${String(next).padStart(3, '0')}`, newName);
      productId = Number(res.lastInsertRowid);
    } else {
      productId = existingProduct(db, input.product_id);
    }
    const res = db
      .prepare(`INSERT INTO receipt (doc_date, product_id, qty, unit_cost, source) VALUES (?, ?, ?, ?, 'manual')`)
      .run(date(input.date), productId, quantity(input.qty), money(input.unit_cost, 'Цена закупки'));
    recalculate(db);
    return { id: Number(res.lastInsertRowid), product_id: productId };
  });
}

export function addSale(db, input) {
  return tx(db, () => {
    const sale = {
      marketplace: existingMarketplace(db, input.marketplace),
      date: date(input.date),
      product_id: existingProduct(db, input.product_id),
      qty: quantity(input.qty),
      unit_price: money(input.unit_price, 'Цена продажи'),
    };
    const res = db
      .prepare(
        `INSERT INTO sale (marketplace, sale_date, product_id, qty, unit_price, source) VALUES (?, ?, ?, ?, ?, 'manual')`,
      )
      .run(sale.marketplace, sale.date, sale.product_id, sale.qty, sale.unit_price);
    const saleId = Number(res.lastInsertRowid);

    const insertExpense = db.prepare(
      `INSERT INTO expense (marketplace, expense_date, category, amount, product_id, sale_id, source)
       VALUES (?, ?, ?, ?, ?, ?, 'manual')`,
    );
    const labels = { commission: 'Комиссия', logistics: 'Логистика', advertising: 'Реклама' };
    for (const [category, label] of Object.entries(labels)) {
      const amount = money(input[category], label, { optional: true });
      if (amount > 0) insertExpense.run(sale.marketplace, sale.date, category, amount, sale.product_id, saleId);
    }

    recalculate(db);
    return { id: saleId, shortage: shortageOf(db, saleId) };
  });
}

export function addReturn(db, input) {
  return tx(db, () => {
    const sale = db
      .prepare(
        `SELECT s.id, s.sale_date, s.qty, COALESCE((SELECT SUM(r.qty) FROM sale_return r WHERE r.sale_id = s.id), 0) AS returned
         FROM sale s WHERE s.id = ?`,
      )
      .get(Number(input.sale_id) || 0);
    if (!sale) throw new ValidationError('Продажа не найдена');
    const returnDate = date(input.date, 'Дата возврата');
    if (returnDate < sale.sale_date) throw new ValidationError('Дата возврата раньше даты продажи');
    const qty = quantity(input.qty);
    if (qty > sale.qty - sale.returned) {
      throw new ValidationError(`Вернуть можно не больше ${sale.qty - sale.returned} шт.`);
    }
    const res = db
      .prepare(`INSERT INTO sale_return (sale_id, return_date, qty, source) VALUES (?, ?, ?, 'manual')`)
      .run(sale.id, returnDate, qty);
    recalculate(db);
    return { id: Number(res.lastInsertRowid) };
  });
}

const DELETABLE = { receipts: 'receipt', sales: 'sale', returns: 'sale_return' };

/**
 * Удаление операции. Данные, пришедшие из API площадки, удалять нельзя —
 * они меняются только следующей синхронизацией (иначе она вернёт их обратно).
 */
export function deleteOperation(db, kind, id) {
  const table = DELETABLE[kind];
  if (!table) throw new ValidationError('Неизвестный тип операции');
  return tx(db, () => {
    const row = db.prepare(`SELECT id, source FROM ${table} WHERE id = ?`).get(id);
    if (!row) throw new ValidationError('Операция не найдена');
    if (row.source === 'api') {
      throw new ValidationError('Операции маркетплейса меняются только синхронизацией с площадкой');
    }
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    recalculate(db);
    return { deleted: id };
  });
}
