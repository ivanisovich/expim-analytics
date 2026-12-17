// FIFO-движок себестоимости. Чистая функция: не знает ни про БД, ни про HTTP,
// поэтому её легко тестировать и переиспользовать (пересчёт, «что если», сверки).
//
// Порядок обработки: по дате; в один день — сначала поступления, потом продажи,
// потом возвраты; внутри одного типа — по id (порядку ввода).
//
// Возврат покупателя возвращает единицы в те же партии, из которых они были
// списаны (с последней), — по исходной себестоимости.
// Если товара не хватает, недостающая часть получает receipt_id = null:
// себестоимость не выдумывается, а продажа попадает в предупреждения.

const ORDER = { receipt: 0, sale: 1, return: 2 };

/**
 * @param {{ receipts: Array<{id, product_id, date, qty, unit_cost}>,
 *           sales:    Array<{id, product_id, date, qty}>,
 *           returns?: Array<{id, sale_id, date, qty}> }} ops
 * @returns {{ allocations: Array<{sale_id, return_id, receipt_id, product_id, op_date, qty, unit_cost}>,
 *             issues: Array<object> }}
 */
export function computeFifo({ receipts = [], sales = [], returns = [] }) {
  const events = [
    ...receipts.map((op) => ({ kind: 'receipt', op })),
    ...sales.map((op) => ({ kind: 'sale', op })),
    ...returns.map((op) => ({ kind: 'return', op })),
  ].sort(
    (a, b) =>
      (a.op.date < b.op.date ? -1 : a.op.date > b.op.date ? 1 : 0) ||
      ORDER[a.kind] - ORDER[b.kind] ||
      a.op.id - b.op.id,
  );

  const queues = new Map(); // product_id → партии в порядке поступления
  const lotById = new Map(); // receipt_id → партия
  const takenBySale = new Map(); // sale_id → что списано (для возвратов)
  const saleById = new Map(sales.map((s) => [s.id, s]));
  const allocations = [];
  const issues = [];

  for (const { kind, op } of events) {
    if (kind === 'receipt') {
      const lot = { receipt_id: op.id, unit_cost: op.unit_cost, left: op.qty };
      if (!queues.has(op.product_id)) queues.set(op.product_id, []);
      queues.get(op.product_id).push(lot);
      lotById.set(op.id, lot);
      continue;
    }

    if (kind === 'sale') {
      let need = op.qty;
      const parts = [];
      for (const lot of queues.get(op.product_id) ?? []) {
        if (need === 0) break;
        if (lot.left === 0) continue;
        const q = Math.min(need, lot.left);
        lot.left -= q;
        need -= q;
        parts.push({ receipt_id: lot.receipt_id, unit_cost: lot.unit_cost, qty: q });
      }
      if (need > 0) {
        parts.push({ receipt_id: null, unit_cost: null, qty: need });
        issues.push({ type: 'shortage', sale_id: op.id, product_id: op.product_id, date: op.date, qty: need });
      }
      takenBySale.set(op.id, parts.map((p) => ({ ...p })));
      for (const p of parts) {
        allocations.push({ sale_id: op.id, return_id: null, product_id: op.product_id, op_date: op.date, ...p });
      }
      continue;
    }

    // kind === 'return'
    const sale = saleById.get(op.sale_id);
    const taken = takenBySale.get(op.sale_id);
    if (!sale || !taken) {
      issues.push({ type: 'return_before_sale', return_id: op.id, sale_id: op.sale_id });
      continue;
    }
    let back = op.qty;
    for (let i = taken.length - 1; i >= 0 && back > 0; i--) {
      const part = taken[i];
      const q = Math.min(back, part.qty);
      if (q === 0) continue;
      part.qty -= q;
      back -= q;
      if (part.receipt_id !== null) lotById.get(part.receipt_id).left += q;
      allocations.push({
        sale_id: sale.id,
        return_id: op.id,
        receipt_id: part.receipt_id,
        product_id: sale.product_id,
        op_date: op.date,
        qty: -q,
        unit_cost: part.unit_cost,
      });
    }
    if (back > 0) issues.push({ type: 'return_exceeds_sale', return_id: op.id, sale_id: sale.id, qty: back });
  }

  return { allocations, issues };
}
