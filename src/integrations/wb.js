// Адаптер Wildberries: ответ API → нормализованные операции.
// Формат входа — упрощённая имитация (см. data/mock-api/wb.json).
import { toKop } from '../util.js';

export const wb = {
  code: 'wb',
  normalize(payload) {
    // Statistics API: одна строка = одна единица товара, время московское.
    // saleID на «S» — продажа, на «R» — возврат (возвраты WB в прототипе не загружаются).
    const sales = [];
    for (const row of payload.sales ?? []) {
      if (!String(row.saleID).startsWith('S')) continue;
      sales.push({
        external_id: row.srid,
        date: row.date.slice(0, 10),
        product_ref: { id_type: 'nm_id', value: String(row.nmId) },
        qty: 1,
        unit_price: toKop(row.priceWithDisc),
      });
    }

    // Отчёт о реализации: в одной строке несколько удержаний — раскладываем по статьям
    const FIELDS = {
      ppvz_sales_commission: 'commission',
      delivery_rub: 'logistics',
      storage_fee: 'storage',
      penalty: 'other',
    };
    const expenses = [];
    for (const row of payload.report ?? []) {
      for (const [field, category] of Object.entries(FIELDS)) {
        if (!row[field]) continue;
        expenses.push({
          external_id: `rrd:${row.rrd_id}:${field}`,
          date: row.sale_dt.slice(0, 10),
          category,
          amount: toKop(row[field]),
          product_ref: { id_type: 'nm_id', value: String(row.nm_id) },
          sale_external_id: row.srid ?? null,
        });
      }
    }

    for (const ad of payload.adv ?? []) {
      expenses.push({
        external_id: `adv:${ad.advertId}:${ad.updTime}:${ad.nmId}`,
        date: ad.updTime.slice(0, 10),
        category: 'advertising',
        amount: toKop(ad.updSum),
        product_ref: { id_type: 'nm_id', value: String(ad.nmId) },
        sale_external_id: ad.srid ?? null,
      });
    }

    return { sales, expenses };
  },
};
