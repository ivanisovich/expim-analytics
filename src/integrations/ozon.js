// Адаптер Ozon: ответ API → нормализованные операции.
// Формат входа — упрощённая имитация (см. data/mock-api/ozon.json).
// В рабочей версии здесь же живёт HTTP-клиент (Client-Id/Api-Key, пагинация, лимиты).
import { toKop } from '../util.js';

// Ozon отдаёт время в UTC, а учёт ведётся по московскому времени (UTC+3).
const utcToMskDate = (iso) => new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 10);

// Сервисы Ozon → статьи управленческого учёта. Неизвестное → 'other' (видно в отчёте, не теряется).
const SERVICE_CATEGORY = {
  MarketplaceServiceItemDirectFlowLogistic: 'logistics',
  MarketplaceServiceItemDelivToCustomer: 'logistics',
  MarketplaceServiceItemReturnFlowLogistic: 'logistics',
  MarketplaceServiceItemFulfillment: 'logistics',
  MarketplaceServiceStorage: 'storage',
};

export const ozon = {
  code: 'ozon',
  /** @returns {{ sales: object[], expenses: object[] }} */
  normalize(payload) {
    const sales = [];
    for (const posting of payload.postings ?? []) {
      if (posting.status !== 'delivered') continue; // в P&L — только доставленные
      for (const item of posting.products ?? []) {
        sales.push({
          external_id: `${posting.posting_number}:${item.sku}`, // в отправлении может быть несколько товаров
          date: utcToMskDate(posting.in_process_at),
          product_ref: { id_type: 'sku', value: String(item.sku) },
          qty: item.quantity,
          unit_price: toKop(item.price),
        });
      }
    }

    const expenses = [];
    for (const op of payload.finance_operations ?? []) {
      const sku = op.items?.[0]?.sku;
      const base = {
        date: op.operation_date.slice(0, 10),
        product_ref: sku ? { id_type: 'sku', value: String(sku) } : null,
        sale_external_id: op.posting?.posting_number && sku ? `${op.posting.posting_number}:${sku}` : null,
      };
      if (op.sale_commission) {
        // Списания в финансовых операциях Ozon отрицательные; у нас расход — положительный
        expenses.push({ ...base, external_id: `${op.operation_id}:commission`, category: 'commission', amount: toKop(-op.sale_commission) });
      }
      for (const service of op.services ?? []) {
        expenses.push({
          ...base,
          external_id: `${op.operation_id}:${service.name}`,
          category: SERVICE_CATEGORY[service.name] ?? 'other',
          amount: toKop(-service.price),
        });
      }
    }

    for (const ad of payload.ads_expenses ?? []) {
      expenses.push({
        external_id: `adv:${ad.campaign_id}:${ad.date}:${ad.sku}`,
        date: ad.date,
        category: 'advertising',
        amount: toKop(ad.spend),
        product_ref: { id_type: 'sku', value: String(ad.sku) },
        sale_external_id: ad.posting_number ? `${ad.posting_number}:${ad.sku}` : null,
      });
    }

    return { sales, expenses };
  },
};
