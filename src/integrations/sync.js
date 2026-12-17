// Синхронизация с площадкой: нормализация → сопоставление товаров → идемпотентный upsert → пересчёт FIFO.
//
// Идемпотентность: ключ записи — (площадка, внешний ID). Повторная загрузка тех же
// операций ничего не меняет; если площадка изменила операцию задним числом
// (меняется хеш нормализованной записи), запись обновляется и отчёты пересчитываются.
import { createHash } from 'node:crypto';
import { tx } from '../db.js';
import { recalculate } from '../service.js';
import { ozon } from './ozon.js';
import { wb } from './wb.js';

export const adapters = { ozon, wb };

const hashOf = (obj) => createHash('sha1').update(JSON.stringify(obj)).digest('hex');

export function syncMarketplace(db, code, payload) {
  const adapter = adapters[code];
  if (!adapter) throw new Error(`Нет адаптера для площадки ${code}`);
  const { sales, expenses } = adapter.normalize(payload);

  const findProduct = db.prepare(
    'SELECT product_id FROM product_mp_link WHERE marketplace = ? AND id_type = ? AND external_id = ?',
  );
  const resolve = (ref) => (ref ? findProduct.get(code, ref.id_type, ref.value)?.product_id ?? null : null);

  const stats = { source: code, inserted: 0, updated: 0, unchanged: 0, unmapped: [] };

  return tx(db, () => {
    // ── Продажи ──
    const getSale = db.prepare('SELECT id, payload_hash FROM sale WHERE marketplace = ? AND external_id = ?');
    const insertSale = db.prepare(
      `INSERT INTO sale (marketplace, external_id, sale_date, product_id, qty, unit_price, source, payload_hash)
       VALUES (?, ?, ?, ?, ?, ?, 'api', ?)`,
    );
    const updateSale = db.prepare(
      `UPDATE sale SET sale_date = ?, product_id = ?, qty = ?, unit_price = ?, payload_hash = ?, updated_at = datetime('now')
       WHERE id = ?`,
    );
    for (const s of sales) {
      const productId = resolve(s.product_ref);
      if (!productId) {
        stats.unmapped.push(`${s.product_ref.id_type}=${s.product_ref.value}`);
        continue;
      }
      const hash = hashOf({ ...s, productId });
      const existing = getSale.get(code, s.external_id);
      if (!existing) {
        insertSale.run(code, s.external_id, s.date, productId, s.qty, s.unit_price, hash);
        stats.inserted++;
      } else if (existing.payload_hash !== hash) {
        updateSale.run(s.date, productId, s.qty, s.unit_price, hash, existing.id);
        stats.updated++;
      } else {
        stats.unchanged++;
      }
    }

    // ── Расходы ──
    const getExpense = db.prepare('SELECT id, payload_hash FROM expense WHERE marketplace = ? AND external_id = ?');
    const saleIdByExt = db.prepare('SELECT id FROM sale WHERE marketplace = ? AND external_id = ?');
    const insertExpense = db.prepare(
      `INSERT INTO expense (marketplace, external_id, expense_date, category, amount, product_id, sale_id, source, payload_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'api', ?)`,
    );
    const updateExpense = db.prepare(
      `UPDATE expense SET expense_date = ?, category = ?, amount = ?, product_id = ?, sale_id = ?, payload_hash = ?,
              updated_at = datetime('now')
       WHERE id = ?`,
    );
    for (const e of expenses) {
      const productId = resolve(e.product_ref);
      if (e.product_ref && !productId) {
        stats.unmapped.push(`${e.product_ref.id_type}=${e.product_ref.value}`);
        continue;
      }
      const saleId = e.sale_external_id ? saleIdByExt.get(code, e.sale_external_id)?.id ?? null : null;
      const hash = hashOf({ ...e, productId, saleId });
      const existing = getExpense.get(code, e.external_id);
      if (!existing) {
        insertExpense.run(code, e.external_id, e.date, e.category, e.amount, productId, saleId, hash);
        stats.inserted++;
      } else if (existing.payload_hash !== hash) {
        updateExpense.run(e.date, e.category, e.amount, productId, saleId, hash, existing.id);
        stats.updated++;
      } else {
        stats.unchanged++;
      }
    }

    if (stats.inserted || stats.updated) recalculate(db);

    stats.unmapped = [...new Set(stats.unmapped)];
    db.prepare(
      'INSERT INTO sync_run (source, inserted, updated, unchanged, unmapped, message) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      code,
      stats.inserted,
      stats.updated,
      stats.unchanged,
      stats.unmapped.length,
      stats.unmapped.length ? `Не сопоставлены товары: ${stats.unmapped.join(', ')}` : null,
    );
    return stats;
  });
}
